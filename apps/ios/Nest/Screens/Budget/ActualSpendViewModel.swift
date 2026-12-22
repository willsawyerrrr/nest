import Foundation
import Observation

/// The Spending and Allowance screens' actual spend: the pay-cycle fortnight or
/// calendar month being reconciled, the month, quarter and financial year holding
/// it, and each target's spend over each from `actual_spend_by_target`. The fortnight steps from the
/// household's stored inflows, never planning mode's sandbox, so planning cannot
/// move it.
@MainActor @Observable
final class ActualSpendViewModel {
    /// The spend last loaded, over whichever range it was loaded for.
    private var loaded: BudgetSpend?
    /// Why the last load failed; any spend already shown stays.
    private(set) var error: NestError?
    /// How far each range is stepped back, so each keeps its own place.
    private var offsets: [SpendingRange: Int] = [:]
    /// Bumped to reload after a write that moves spend.
    private(set) var revision = 0

    private let data: NestData
    private let fortnight: @Sendable (SpendFortnightInput) async throws -> SpendPeriod
    private let now: @Sendable () -> Date
    private let periods: ViewPeriodStore

    init(
        data: NestData = .live,
        fortnight: @escaping @Sendable (SpendFortnightInput) async throws -> SpendPeriod =
            ScreenEngine.spendFortnight,
        now: @escaping @Sendable () -> Date = Date.init,
        periods: ViewPeriodStore = .shared
    ) {
        self.periods = periods
        self.data = data
        self.fortnight = fortnight
        self.now = now
    }

    /// The range reconciled, shared by every screen showing actual spend.
    var range: SpendingRange {
        get { periods.spendingRange }
        set { periods.spendingRange = newValue }
    }

    /// The period plans are compared over in `range`.
    var planPeriod: PlanPeriod { range.planPeriod(payCycle: periods.payCycle) }

    /// The periods' spend; nil while the first of `range`'s loads.
    var spend: BudgetSpend? { loaded?.periods.range == range ? loaded : nil }

    /// The fortnight or calendar month shown; nil until it is placed.
    var period: SpendPeriod? { spend?.periods.shown }

    /// Whole spans of `range` back from the current one: 0 or negative.
    var offset: Int { offsets[range] ?? 0 }

    /// Whether the span shown holds today, past which there is nothing to step to.
    var isCurrent: Bool { offset == 0 }

    /// The earlier span shown, whose budget items the screen lists; `nil` for today's.
    var viewing: SpendPeriod? { isCurrent ? nil : period }

    /// What a load reads; the screen reloads whenever it changes.
    struct Request: Equatable {
        let range: SpendingRange
        let offset: Int
        let revision: Int
    }

    var request: Request { Request(range: range, offset: offset, revision: revision) }

    /// Steps to the span before the one shown.
    func previous() { offsets[range] = offset - 1 }

    /// Steps to the span after the one shown, never past the current one.
    func next() { offsets[range] = min(0, offset + 1) }

    /// Reloads the spend, as after a write that moves it.
    func refresh() { revision += 1 }

    /// Places the fortnight from the inflows, or the calendar month from today
    /// alone, then streams each period's spend, cached first. Call from `.task(id: request)`.
    func load() async {
        let request = request
        let today = InflowsPresentation.isoDate(
            now(), in: await data.householdCalendar(.current).timeZone)
        var placed: SpendPeriod?
        error = nil
        do {
            if request.range == .calendarMonth {
                return try await show(
                    BudgetSpendPeriods.calendarMonth(today: today, offset: request.offset),
                    in: .calendarMonth, today: today)
            }
            for try await snapshot in data.rows(Inflow.self) {
                let period = try await fortnight(
                    SpendFortnightInput(
                        inflows: snapshot.rows.map(SpendFortnightInput.PayCycleInflow.init),
                        today: today, offset: request.offset))
                guard period != placed else { continue }
                placed = period
                try await show(period, in: .payCycle, today: today)
            }
        } catch is CancellationError {
            return
        } catch {
            self.error = (NestError.from(error) as? NestError) ?? NestError(.unknown)
        }
    }

    /// Shows `period` of `range`, keeping any spend already loaded for it, and reads its spend.
    private func show(_ period: SpendPeriod, in range: SpendingRange, today: String) async throws {
        let periods = BudgetSpendPeriods(range, shown: period, today: today)
        if loaded?.periods != periods { loaded = BudgetSpend(periods: periods) }
        try await read(periods)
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
        guard loaded?.periods == periods else { return }
        loaded?.byPeriod[range] = spend
    }
}
