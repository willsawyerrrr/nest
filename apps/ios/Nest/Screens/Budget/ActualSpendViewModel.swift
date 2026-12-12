import Foundation
import Observation

/// The Spending and Allowance screens' actual spend: the pay-cycle fortnight being reconciled,
/// the month, quarter and financial year holding it, and each target's spend
/// over each from `actual_spend_by_target`. The fortnight steps from the
/// household's stored inflows, never planning mode's sandbox, so planning cannot
/// move it.
@MainActor @Observable
final class ActualSpendViewModel {
    /// The fortnight shown; nil until the inflows have loaded.
    private(set) var period: SpendPeriod?
    /// The periods' spend; nil while the first of it loads.
    private(set) var spend: BudgetSpend?
    /// Why the last load failed; any spend already shown stays.
    private(set) var error: NestError?
    /// Whole fortnights back from the current one: 0 or negative.
    private(set) var offset = 0
    /// Bumped to reload after a write that moves spend.
    private(set) var revision = 0

    private let data: NestData
    private let fortnight: @Sendable (SpendFortnightInput) async throws -> SpendPeriod
    private let now: @Sendable () -> Date

    init(
        data: NestData = .live,
        fortnight: @escaping @Sendable (SpendFortnightInput) async throws -> SpendPeriod =
            ScreenEngine.spendFortnight,
        now: @escaping @Sendable () -> Date = Date.init
    ) {
        self.data = data
        self.fortnight = fortnight
        self.now = now
    }

    /// Whether the fortnight shown holds today, past which there is nothing to step to.
    var isCurrent: Bool { offset == 0 }

    /// The earlier fortnight shown, whose budget items the screen lists; `nil` for today's.
    var viewing: SpendPeriod? { isCurrent ? nil : period }

    /// What a load reads; the screen reloads whenever it changes.
    struct Request: Equatable {
        let offset: Int
        let revision: Int
    }

    var request: Request { Request(offset: offset, revision: revision) }

    /// Steps to the fortnight before the one shown.
    func previous() { offset -= 1 }

    /// Steps to the fortnight after the one shown, never past the current one.
    func next() { offset = min(0, offset + 1) }

    /// Reloads the spend, as after a write that moves it.
    func refresh() { revision += 1 }

    /// Places the fortnight from the inflows, then streams each period's spend,
    /// cached first. Call from `.task(id: request)`.
    func load() async {
        let request = request
        let today = InflowsPresentation.isoDate(
            now(), in: await data.householdCalendar(.current).timeZone)
        var loaded: SpendPeriod?
        error = nil
        do {
            for try await snapshot in data.rows(Inflow.self) {
                let period = try await fortnight(
                    SpendFortnightInput(
                        inflows: snapshot.rows.map(SpendFortnightInput.PayCycleInflow.init),
                        today: today, offset: request.offset))
                guard period != loaded else { continue }
                loaded = period
                self.period = period
                let periods = BudgetSpendPeriods(fortnight: period, today: today)
                if spend?.periods != periods { spend = BudgetSpend(periods: periods) }
                try await read(periods)
            }
        } catch is CancellationError {
            return
        } catch {
            self.error = (NestError.from(error) as? NestError) ?? NestError(.unknown)
        }
    }

    /// Reads every period at once, publishing each as it lands.
    private func read(_ periods: BudgetSpendPeriods) async throws {
        let data = data
        try await withThrowingTaskGroup(of: Void.self) { group in
            for range in periods.all {
                group.addTask {
                    for try await snapshot in data.rpcRows(
                        SpendReads.byTarget, params: SpendRangeParams(range),
                        as: TargetSpendRow.self)
                    {
                        await self.store(TargetSpend(rows: snapshot.rows), for: range, of: periods)
                    }
                }
            }
            try await group.waitForAll()
        }
    }

    private func store(_ spend: TargetSpend, for range: SpendPeriod, of periods: BudgetSpendPeriods) {
        guard self.spend?.periods == periods else { return }
        self.spend?.byPeriod[range] = spend
    }
}
