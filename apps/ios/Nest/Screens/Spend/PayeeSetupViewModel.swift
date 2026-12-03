import Foundation
import Observation

/// Every row the payee setup screen reads: the window's spend per payee, the
/// targets it may be sent to, and the member choices made for its payees.
struct PayeeSetupRows: Codable, Sendable, Equatable {
    var payees: [PayeeSpendRow] = []
    var lines: [BudgetLine] = []
    var allowances: [MemberAllowance] = []
    var members: [Member] = []

    /// How many calendar months back the screen looks.
    static let months = 3

    /// The tables behind the screen, the spend from local day `since` on. The
    /// spend skips the row cache: a review elsewhere moves it.
    static func sources(since: String) -> [TableSource<PayeeSetupRows>] {
        [
            .rpc(PayeeSpendRow.function, params: ["p_start": since], as: PayeeSpendRow.self, cached: false) {
                $0.payees = $1
            },
            .table(BudgetLine.self) { $0.lines = $1 },
            .table(MemberAllowance.self) { $0.allowances = $1 },
            .table(Member.self) { $0.members = $1 },
        ]
    }
}

/// One payee as the setup screen lists it.
struct PayeeSetupRow: Equatable, Sendable, Identifiable {
    /// The payee's key: trimmed and lower-cased.
    let id: String
    /// The payee as most recently shown.
    let payee: String
    let spentCents: Int
    /// `3 payments · Counts toward Groceries · By default`.
    let detail: String
    let current: SpendTarget?
    let suggestion: RuleSuggestion?
}

/// The setup screen's lists: payees still counting automatically, and those
/// rules already place, each largest first.
struct PayeeSetupPresentation: Equatable, Sendable {
    let toSort: [PayeeSetupRow]
    let sorted: [PayeeSetupRow]
    /// The targets a payee may be sent to: those live today.
    let choices: [SpendChoiceSection]

    /// `history` holds the member choices made for the payees; `today` is the local day.
    init(rows: PayeeSetupRows, targets: SpendTargets, history: PayeeHistory, today: String) {
        let byPayee = Dictionary(grouping: rows.payees, by: \.payee)
        var toSort: [PayeeSetupRow] = []
        var sorted: [PayeeSetupRow] = []
        for (key, parts) in byPayee {
            let spent = parts.reduce(0) { $0 + $1.spentCents }
            guard spent > 0 else { continue }
            let count = parts.reduce(0) { $0 + $1.transactionCount }
            let largest = parts.max { $0.spentCents < $1.spentCents }!
            let destinations = Set(parts.compactMap(\.target))
            let reasons = Set(parts.map(\.reason))
            let isAutomatic = reasons.contains(.default) || reasons.contains(.suggestion)
            let current = destinations.count == 1 ? destinations.first : nil
            let toward = current.map(targets.name) ?? "\(destinations.count) places"
            let why = reasons.count == 1 ? CountsToward.reason(largest.reason) : "Mixed"
            let row = PayeeSetupRow(
                id: key, payee: largest.description, spentCents: spent,
                detail: "\(count) \(count == 1 ? "payment" : "payments") · Counts toward \(toward) · \(why)",
                current: current,
                suggestion: isAutomatic ? history.suggestion(forKey: key, targets: targets, today: today) : nil)
            if !isAutomatic && reasons.contains(.rule) {
                sorted.append(row)
            } else {
                toSort.append(row)
            }
        }
        let order: (PayeeSetupRow, PayeeSetupRow) -> Bool = {
            ($0.spentCents, $1.payee) > ($1.spentCents, $0.payee)
        }
        self.toSort = toSort.sorted(by: order)
        self.sorted = sorted.sorted(by: order)
        choices = targets.choices(on: today)
    }
}

/// Loads the past three months of spend by payee and sends a payee to a target
/// by making a rule for it, backdated over those months.
@MainActor @Observable
final class PayeeSetupViewModel {
    private(set) var state: ScreenState<PayeeSetupPresentation> = .loading

    private let data: NestData
    private let now: @Sendable () -> Date
    /// Local days are read in the household's timezone once its row is read.
    private var calendar: Calendar
    private let dismissals: RuleSuggestionDismissals
    private var lines: [BudgetLine] = []

    init(
        data: NestData = .live, now: @escaping @Sendable () -> Date = Date.init, calendar: Calendar = .current,
        dismissals: RuleSuggestionDismissals = .standard
    ) {
        self.data = data
        self.now = now
        self.calendar = calendar
        self.dismissals = dismissals
    }

    /// The household's local day.
    var today: String { InflowsPresentation.isoDate(now(), in: calendar.timeZone) }

    /// The first local day the screen reads: three calendar months before today.
    var since: String { SpendDates.adding(months: -PayeeSetupRows.months, to: today) }

    /// Streams the rows until the fresh fetch lands, then reads the member
    /// choices made for the payees. Call from `.task`.
    func load() async {
        calendar = await data.householdCalendar(calendar)
        let today = today
        let userID = try? await data.userID()
        let stream = RowsCombiner.stream(
            initial: PayeeSetupRows(), sources: PayeeSetupRows.sources(since: since), data: data)
        do {
            for try await snapshot in stream {
                let rows = snapshot.rows
                lines = rows.lines
                let targets = SpendTargets(
                    lines: rows.lines, allowances: rows.allowances, members: rows.members, userID: userID)
                var history = PayeeHistory(dismissed: dismissals.all)
                if !snapshot.isCached {
                    history.choices = await choices(Array(Set(rows.payees.map(\.payee))).sorted())
                }
                state = .loaded(
                    PayeeSetupPresentation(rows: rows, targets: targets, history: history, today: today),
                    isRefreshing: snapshot.isCached, refreshError: nil)
            }
        } catch is CancellationError {
            return
        } catch {
            let failure = (NestError.from(error) as? NestError) ?? NestError(.unknown)
            if let content = state.value {
                state = .loaded(content, isRefreshing: false, refreshError: failure)
            } else {
                state = .failed(failure)
            }
        }
    }

    func retry() async {
        if state.value == nil { state = .loading }
        await load()
    }

    /// Sends `payee` to `target`: a rule for exactly that payee, applied from
    /// the start of the window, or from a later start of `target`'s item.
    /// Returns the failure's fixed copy, or nil once it lands.
    func send(_ payee: String, to target: SpendTarget) async -> String? {
        var from = since
        if let id = target.budgetLineId, let starts = lines.first(where: { $0.id == id })?.startsOn,
            starts > from
        {
            from = starts
        }
        do {
            try await data.createPayeeRule(payee, target: target, applyFrom: from)
        } catch {
            return SpendRuleCopy.failure(error)
        }
        await load()
        return nil
    }

    /// Sets aside the suggestion to send `payee` to `target`.
    func dismissSuggestion(_ payee: String, target: SpendTarget) async {
        dismissals.dismiss(payee: payee, target: target)
        await load()
    }

    /// The member choices made for `payees`; none when the read fails.
    private func choices(_ payees: [String]) async -> [PayeeChoiceRow] {
        guard !payees.isEmpty else { return [] }
        var rows: [PayeeChoiceRow] = []
        do {
            for try await snapshot in data.rpcRows(
                PayeeChoiceRow.function, params: ["p_payees": payees], as: PayeeChoiceRow.self, cached: false)
            {
                rows = snapshot.rows
            }
        } catch {
            return []
        }
        return rows
    }
}
