import Foundation
import Observation

/// The Spending and Allowance screens' actual spend: the pay-cycle period or
/// calendar month being reconciled, the month, quarter and financial year holding
/// it, and each target's spend over each from `actual_spend_by_target`. The pay cycle steps from the
/// household's stored cycle and inflows, never planning mode's sandbox, so planning cannot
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
    private let place: @Sendable (PayCyclePeriodInput) async throws -> PayCyclePeriod
    private let now: @Sendable () -> Date
    private let periods: ViewPeriodStore

    init(
        data: NestData = .live,
        place: @escaping @Sendable (PayCyclePeriodInput) async throws -> PayCyclePeriod =
            ScreenEngine.payCyclePeriod,
        now: @escaping @Sendable () -> Date = Date.init,
        periods: ViewPeriodStore = .shared
    ) {
        self.periods = periods
        self.data = data
        self.place = place
        self.now = now
    }

    /// The range reconciled, shared by every screen showing actual spend.
    var range: SpendingRange {
        get { periods.spendingRange }
        set { periods.spendingRange = newValue }
    }

    /// The pay cycle's cadence over the span shown; the household's current one until it is placed.
    private var cadence: PlanPeriod { spend?.periods.cadence ?? periods.payCycle }

    /// The period plans are compared over in `range`.
    var planPeriod: PlanPeriod { range.planPeriod(payCycle: cadence) }

    /// One of the spans shown, as in "Spent this fortnight".
    var noun: String { range.noun(payCycle: cadence) }

    /// The periods' spend; nil while the first of `range`'s loads.
    var spend: BudgetSpend? { loaded?.periods.range == range ? loaded : nil }

    /// The pay-cycle period or calendar month shown; nil until it is placed.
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

    /// Places the pay cycle from its history and the inflows, or the calendar month from today
    /// alone, then streams each period's spend, cached first. Call from `.task(id: request)`.
    func load() async {
        let request = request
        let today = InflowsPresentation.isoDate(
            now(), in: await data.householdCalendar(.current).timeZone)
        var placed: PayCyclePeriod?
        error = nil
        do {
            if request.range == .calendarMonth {
                return try await show(
                    BudgetSpendPeriods(
                        .calendarMonth,
                        shown: BudgetSpendPeriods.calendarMonth(today: today, offset: request.offset),
                        today: today))
            }
            let stream = RowsCombiner.stream(
                initial: PayCycleRows(), sources: PayCycleRows.sources, data: data)
            for try await snapshot in stream {
                let period = try await place(
                    PayCyclePeriodInput(
                        cycles: snapshot.rows.cycles, inflows: snapshot.rows.inflows, today: today,
                        offset: request.offset))
                guard period != placed else { continue }
                placed = period
                try await show(
                    BudgetSpendPeriods(
                        .payCycle,
                        shown: SpendPeriod(
                            periodStart: period.periodStart, periodEnd: period.periodEnd),
                        today: today, cadence: period.cadence, turn: period.turn))
            }
        } catch is CancellationError {
            return
        } catch {
            self.error = (NestError.from(error) as? NestError) ?? NestError(.unknown)
        }
    }

    /// Shows `periods`, keeping any spend already loaded for them, and reads their spend.
    private func show(_ periods: BudgetSpendPeriods) async throws {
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
