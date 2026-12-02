import Foundation
import Observation

/// One rule as the editor lists it.
struct SpendRuleRow: Equatable, Sendable, Identifiable {
    let rule: CurrentSpendRule
    /// Each condition in words: `Payee contains "Woolworths"`.
    let conditions: [String]
    /// `Applies from 1 Jul 2026`.
    let since: String?
    var id: String { rule.id }
}

/// A budget item's implicit rule as the editor lists it, read-only.
struct ItemRuleRow: Equatable, Sendable {
    /// Each condition in words: `Payee contains "Spotify"`.
    let conditions: [String]
    /// `Starts 1 Dec 2026` or `Until 1 Jul 2026`, outside the item's open lifespan.
    let lifespan: String?
}

/// A recent transaction a draft rule matches, and where it counts now.
struct SpendRuleMatch: Equatable, Sendable, Identifiable {
    let id: String
    let title: String
    /// `20 Nov 2026 · now Groceries`.
    let detail: String
    let amountCents: Int

    /// The preview's heading for `count` matches: `Would count 3 transactions from the last 90 days here`.
    static func heading(_ count: Int) -> String {
        "Would count \(count) transaction\(count == 1 ? "" : "s") from the last \(SpendRulesRows.previewDays) days here"
    }
}

/// What the editor renders for one target.
struct SpendRulesContent: Equatable, Sendable {
    let rows: SpendRulesRows
    let target: SpendTarget
    let targets: SpendTargets
    let today: String
    let calendar: Calendar

    var rules: [SpendRuleRow] {
        rows.rules(for: target).map { rule in
            SpendRuleRow(
                rule: rule, conditions: describe(SpendRuleConditions(rule)),
                since: rule.firstValidFrom.map {
                    "Applies from \(BudgetPresentation.date(GiftsPresentation.localDate($0, calendar: calendar)))"
                })
        }
    }

    /// The target item's implicit rule, from its name, amount and funding account.
    var itemRule: ItemRuleRow? {
        rows.itemRule(for: target).map { rule in
            let lifespan: String? =
                if let starts = rule.startsOn, starts > today {
                    "Starts \(BudgetPresentation.date(starts))"
                } else if let retired = rule.retiredOn {
                    "Until \(BudgetPresentation.date(retired))"
                } else {
                    nil
                }
            return ItemRuleRow(conditions: describe(rule.conditions), lifespan: lifespan)
        }
    }

    var categoryGroups: [UpCategoryGroup] { UpCategories.groups(rows.categories) }

    var accountOptions: [(id: String, name: String)] {
        rows.accounts.compactMap { account in
            guard let id = account.id, let name = account.name else { return nil }
            return (id, accountLabel(name))
        }
    }

    /// Each condition of `conditions` in words, as the list shows a rule.
    func describe(_ conditions: SpendRuleConditions) -> [String] {
        var lines: [String] = []
        if let pattern = conditions.descriptionPattern {
            lines.append(
                "Payee \(conditions.descriptionMatch == .equals ? "is" : "contains") “\(pattern)”")
        }
        if let ids = conditions.upCategoryIds {
            lines.append(
                "Category is \(ids.map { UpCategories.pickerLabel(rows.categories, $0) }.joined(separator: ", "))")
        }
        if let ids = conditions.accountIds {
            let names = Dictionary(accountOptions.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
            lines.append("Account is \(ids.map { names[$0] ?? "an account" }.joined(separator: ", "))")
        }
        if let cents = conditions.amountCents {
            lines.append("Amount is \(MoneyFormat.cents(cents))")
        } else if let min = conditions.amountMinCents, let max = conditions.amountMaxCents {
            lines.append("Amount is \(MoneyFormat.cents(min)) to \(MoneyFormat.cents(max))")
        } else if let min = conditions.amountMinCents {
            lines.append("Amount is at least \(MoneyFormat.cents(min))")
        } else if let max = conditions.amountMaxCents {
            lines.append("Amount is at most \(MoneyFormat.cents(max))")
        }
        if let text = conditions.textPattern { lines.append("A note or message contains “\(text)”") }
        return lines
    }

    /// The window's spend transactions `conditions` matches and the rule would
    /// take, newest first, and where each counts now. A transaction a member
    /// sent somewhere (a split included) stays put, and one a live rule ahead
    /// takes is that rule's: a new rule (no `ruleID`) goes last in the
    /// household's order, and the edited rule `ruleID` keeps its place. A
    /// budget item's rule matches only within its lifespan.
    func matches(_ conditions: SpendRuleConditions, editing ruleID: String? = nil) -> [SpendRuleMatch] {
        let resolved = Dictionary(grouping: rows.resolutions, by: \.transactionId)
        let line = target.budgetLineId.flatMap { id in rows.lines.first { $0.id == id } }
        let position = ruleID.flatMap { id in rows.rules.firstIndex { $0.id == id } }
        let ahead = rows.rules[..<(position ?? rows.rules.endIndex)].filter { $0.id != ruleID }
        let edited = position.map { SpendRuleConditions(rows.rules[$0]) }
        return rows.transactions.compactMap { transaction in
            guard let resolution = resolved[transaction.id], let now = resolution.first,
                conditions.matches(transaction)
            else { return nil }
            let day = GiftsPresentation.localDate(transaction.postedAt, calendar: calendar)
            if let line, !line.isActive(on: day) { return nil }
            if resolution.contains(where: { $0.reason == .memberChoice || $0.reason == .confirmedSuggestion }) {
                return nil
            }
            if ahead.contains(where: { takes($0, transaction, on: day) }) { return nil }
            // A co-member's private rule, unnamed: ahead of a new rule, and of an
            // edited one whose saved conditions it beat.
            if now.reason == .rule, now.ruleId == nil, edited?.matches(transaction) ?? true { return nil }
            return SpendRuleMatch(
                id: transaction.id,
                title: transaction.description.isEmpty ? "Card purchase" : transaction.description,
                detail: "\(BudgetPresentation.date(day)) · now \(now.target.map(targets.name) ?? "")",
                amountCents: transaction.amountCents)
        }
    }

    /// Whether the live `rule` takes `transaction`, posted on local day `day`.
    private func takes(_ rule: CurrentSpendRule, _ transaction: LedgerTransaction, on day: String) -> Bool {
        guard SpendRuleConditions(rule).matches(transaction) else { return false }
        guard let id = rule.budgetLineId, let line = rows.lines.first(where: { $0.id == id }) else { return true }
        return line.isActive(on: day)
    }

    /// A move's line in the backdate preview: `20 Nov 2026 · Groceries → Rent`.
    func describe(_ move: SpendRuleMove) -> String {
        let day = BudgetPresentation.date(GiftsPresentation.localDate(move.postedAt, calendar: calendar))
        let from = move.from.map(targets.name) ?? SpendTargets.notBudgetedName
        let to = move.to.map(targets.name) ?? SpendTargets.notBudgetedName
        return "\(day) · \(from) → \(to)"
    }
}

/// Loads one target's spend rules with the recent spend their preview matches,
/// and writes rules through the `spend_rule` RPCs, reloading after each.
@MainActor @Observable
final class SpendRulesViewModel {
    private(set) var state: ScreenState<SpendRulesContent> = .loading
    /// Why the last reorder failed.
    private(set) var moveFailure: String?

    let target: SpendTarget
    private let data: NestData
    private let now: @Sendable () -> Date
    private let calendar: Calendar

    init(
        target: SpendTarget, data: NestData = .live, now: @escaping @Sendable () -> Date = Date.init,
        calendar: Calendar = .current
    ) {
        self.target = target
        self.data = data
        self.now = now
        self.calendar = calendar
    }

    var today: String { InflowsPresentation.isoDate(now()) }

    /// What every rule write invalidates.
    static let invalidated = SpendReads.ruleWrites

    /// Streams the rows until the fresh fetch lands. Call from `.task`.
    func load() async {
        let today = today
        let userID = try? await data.userID()
        let stream = RowsCombiner.stream(
            initial: SpendRulesRows(),
            sources: SpendRulesRows.sources(
                since: SpendDates.adding(-SpendRulesRows.previewDays, to: today), calendar: calendar),
            data: data)
        do {
            for try await snapshot in stream {
                let rows = snapshot.rows
                let targets = SpendTargets(
                    lines: rows.lines, members: rows.members,
                    currentMemberID: rows.members.first { $0.userId == userID }?.id)
                state = .loaded(
                    SpendRulesContent(
                        rows: rows, target: target, targets: targets, today: today, calendar: calendar),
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

    /// Adds a rule for the target, at the end of the household's order.
    func create(_ conditions: SpendRuleConditions, applyFrom: String?) async throws {
        try await data.call(
            "create_spend_rule",
            params: SpendRuleParams(target: target, conditions: conditions, applyFrom: applyFrom),
            invalidating: Self.invalidated)
        await load()
    }

    /// Replaces the rule `id`'s conditions, keeping its place in the order.
    func update(id: String, _ conditions: SpendRuleConditions, applyFrom: String?) async throws {
        try await data.call(
            "update_spend_rule",
            params: SpendRuleParams(ruleID: id, conditions: conditions, applyFrom: applyFrom),
            invalidating: Self.invalidated)
        await load()
    }

    /// Stops the rule `id`, from now or from local day `applyFrom`.
    func retire(id: String, applyFrom: String?) async throws {
        try await data.call(
            "delete_spend_rule", params: SpendRuleParams(ruleID: id, applyFrom: applyFrom).deleteParams,
            invalidating: Self.invalidated)
        await load()
    }

    /// What a change would move, changing nothing: a create (no `id`), an edit,
    /// or with `retire` a retirement, from local day `applyFrom`.
    func preview(
        id: String?, _ conditions: SpendRuleConditions?, applyFrom: String, retire: Bool = false
    ) async throws -> [SpendRuleMove] {
        let params = SpendRuleParams(
            ruleID: id, target: id == nil ? target : nil, conditions: conditions, applyFrom: applyFrom,
            retire: retire)
        var moves: [SpendRuleMove] = []
        for try await snapshot in data.rpcRows(
            "preview_spend_rule", params: params, as: SpendRuleMove.self, cached: false)
        {
            moves = snapshot.rows
        }
        return moves
    }

    /// Moves the rule `id` one place earlier (`step` -1) or later (1) among the target's rules.
    func move(id: String, by step: Int) async {
        guard let order = state.value?.rows.reordered(moving: id, by: step, within: target) else {
            return
        }
        moveFailure = nil
        do {
            try await data.call(
                "reorder_spend_rules", params: ["p_rule_ids": order], invalidating: Self.invalidated)
        } catch {
            moveFailure = SpendRuleCopy.failure(error, fallback: SpendRuleCopy.moveFailed)
        }
        await load()
    }
}
