import Foundation
import Observation

/// What the Summary screen renders once loaded.
struct SummaryContent: Equatable, Sendable {
    let summary: BudgetSummary
    let members: [Member]
    /// The Summary of the real rows while planning mode is on, to compare against.
    var baseline: BudgetSummary?
    /// The cash-flow Sankey's graphs in each period, from the same rows as `summary`.
    var cashFlow: [PlanPeriod: CashFlowGraphs] = [:]
    /// How far setting up has got, from the real rows; nil once it is finished.
    var getStarted: GetStarted?
}

/// Loads the household's rows through the cache, runs the reconciliation in the
/// engine and publishes the result. The pattern every native screen follows:
/// rows stream in cached-then-fresh, each snapshot is reduced to the screen's
/// content, and `state` carries loading, loaded (refreshing or stale) and failed.
@MainActor @Observable
final class SummaryViewModel {
    private(set) var state: ScreenState<SummaryContent> = .loading
    /// How many transactions await the member's review, or nil while loading,
    /// while their transaction review prompt is off, or when the count fails.
    private(set) var toReview: Int?
    /// Whether the household has a Redbark or openfeed connection, read only while setting up.
    private(set) var hasBankFeed = false
    var basis: IncomeBasis {
        didSet { defaults.set(basis.rawValue, forKey: Self.basisKey) }
    }

    static let basisKey = "summary-income-basis"

    private let data: NestData
    private let summarise: @Sendable (SummaryInput) async throws -> BudgetSummary
    private let cashFlow: @Sendable (SummaryInput, PlanPeriod) async throws -> CashFlowGraphs
    private let now: @Sendable () -> Date
    private let defaults: UserDefaults
    private let planning: PlanningStore

    init(
        data: NestData = .live,
        summarise: @escaping @Sendable (SummaryInput) async throws -> BudgetSummary =
            ScreenEngine.summarise,
        cashFlow: @escaping @Sendable (SummaryInput, PlanPeriod) async throws -> CashFlowGraphs =
            ScreenEngine.cashFlow,
        now: @escaping @Sendable () -> Date = Date.init,
        defaults: UserDefaults = .standard,
        planning: PlanningStore = .shared
    ) {
        self.planning = planning
        self.data = data
        self.summarise = summarise
        self.cashFlow = cashFlow
        self.now = now
        self.defaults = defaults
        basis = defaults.string(forKey: Self.basisKey).flatMap(IncomeBasis.init) ?? .takeHome
    }

    /// Streams the screen's rows until the fresh fetch lands, counting the
    /// transactions awaiting review alongside. Call from `.task`.
    func load() async {
        async let review: Void = loadReviewCount()
        await loadSummary()
        if state.value?.getStarted != nil {
            await loadBankFeed(RedbarkConnection.self)
            if !hasBankFeed { await loadBankFeed(OpenfeedConnection.self) }
        }
        await review
    }

    /// Reads whether a bank is connected through `source`; a failed read leaves the
    /// checklist's optional bank step as it was.
    private func loadBankFeed<Source: NestRow>(_ source: Source.Type) async {
        do {
            for try await snapshot in data.rows(source) {
                hasBankFeed = !snapshot.rows.isEmpty
            }
        } catch {}
    }

    private func loadSummary() async {
        let instant = now()
        let year = await data.financialYear(containing: instant)
        let stream = RowsCombiner.stream(
            initial: SummaryRows(),
            sources: SummaryRows.sources(financialYear: year),
            data: data)
        do {
            for try await snapshot in stream {
                planning.select(household: snapshot.rows.members.first?.householdId)
                let sandbox = planning.state
                let input = (sandbox.active ? snapshot.rows.sandboxed(by: sandbox) : snapshot.rows)
                    .input(now: instant)
                let summary = try await summarise(input)
                var graphs: [PlanPeriod: CashFlowGraphs] = [:]
                for period in PlanPeriod.allCases {
                    graphs[period] = try await cashFlow(input, period)
                }
                let baseline =
                    sandbox.active ? try await summarise(snapshot.rows.input(now: instant)) : nil
                let progress = GetStarted(rows: snapshot.rows)
                state = .loaded(
                    SummaryContent(
                        summary: summary, members: snapshot.rows.members, baseline: baseline,
                        cashFlow: graphs, getStarted: progress.isNeeded ? progress : nil),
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

    /// Counts the transactions awaiting review when the member's transaction review
    /// prompt is on (an absent preference row means off): the one toggle governs
    /// the push and the Summary card alike.
    func loadReviewCount() async {
        do {
            var preferences: [NotificationPreference] = []
            for try await snapshot in data.rows(
                NotificationPreference.self,
                filters: [.eq("trigger", NotificationTrigger.transactionReview.rawValue)],
                cached: false)
            {
                preferences = snapshot.rows
            }
            guard NotificationsPresentation.isEnabled(.transactionReview, in: preferences) else {
                toReview = nil
                return
            }
            toReview = try await data.count(
                LedgerTransaction.self, filters: TransactionReviewRows.awaitingReview)
        } catch is CancellationError {
            return
        } catch {
            toReview = nil
        }
    }

    /// The setup checklist to show, or nil once setting up is finished.
    var getStarted: GetStarted? {
        guard var progress = state.value?.getStarted else { return nil }
        if hasBankFeed { progress.done.insert(.bank) }
        return progress
    }

    /// Discards the shown state and loads again.
    func retry() async {
        if state.value == nil { state = .loading }
        await load()
    }
}
