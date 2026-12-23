import Foundation
import Testing

@testable import Nest

@MainActor
@Suite struct ViewPeriodStoreTests {
    private let start = Date(timeIntervalSince1970: 1_796_000_000)

    /// A store the member has moved off the pay cycle.
    private func switched() -> ViewPeriodStore {
        let store = ViewPeriodStore()
        store.period = .monthly
        store.spendingRange = .calendarMonth
        return store
    }

    @Test func startsOnThePayCycle() {
        #expect(ViewPeriodStore().period == .fortnightly)
        #expect(ViewPeriodStore().spendingRange == .payCycle)
        #expect(ViewPeriodStore(payCycle: { .monthly }).period == .monthly)
    }

    @Test func followsThePayCycleUntilThePeriodIsChosen() {
        final class Household { var cycle = PlanPeriod.fortnightly }
        let household = Household()
        let store = ViewPeriodStore(payCycle: { household.cycle })
        household.cycle = .weekly
        #expect(store.period == .weekly)
        store.period = .monthly
        household.cycle = .fortnightly
        #expect(store.period == .monthly)
        store.reset()
        #expect(store.period == .fortnightly)
    }

    @Test func aMonthlyPayCycleIsNeverCalledACalendarMonth() {
        #expect(SpendingRange.payCycle.noun(payCycle: .weekly) == "week")
        #expect(SpendingRange.payCycle.noun(payCycle: .fortnightly) == "fortnight")
        #expect(SpendingRange.payCycle.noun(payCycle: .monthly) == "pay month")
        #expect(SpendingRange.calendarMonth.noun(payCycle: .monthly) == "calendar month")
    }

    @Test func thePlanPeriodAndSpendingRangeAreSeparate() {
        let store = ViewPeriodStore()
        store.period = .monthly
        #expect(store.spendingRange == .payCycle)
        store.period = .weekly
        store.spendingRange = .calendarMonth
        #expect(store.period == .weekly)
    }

    @Test func aShorterAbsenceKeepsTheChoices() {
        let store = switched()
        store.left(.inactive, at: start)
        store.returned(from: .inactive, at: start.addingTimeInterval(30 * 60 - 1))
        #expect(store.period == .monthly)
        #expect(store.spendingRange == .calendarMonth)
    }

    @Test func thirtyMinutesAwayResetsBoth() {
        let store = switched()
        store.left(.inactive, at: start)
        store.returned(from: .inactive, at: start.addingTimeInterval(30 * 60))
        #expect(store.period == .fortnightly)
        #expect(store.spendingRange == .payCycle)
    }

    @Test func anAbsenceIsTimedFromItsFirstDepartureAndOnlyOnce() {
        let store = switched()
        store.left(.inactive, at: start)
        store.left(.inactive, at: start.addingTimeInterval(20 * 60))
        store.returned(from: .inactive, at: start.addingTimeInterval(31 * 60))
        #expect(store.period == .fortnightly)

        store.period = .weekly
        store.returned(from: .inactive, at: start.addingTimeInterval(90 * 60))
        #expect(store.period == .weekly)
    }

    @Test func overlappingAbsencesAreTimedFromTheEarliestUntilTheLastEnds() {
        let store = switched()
        store.left(.inactive, at: start)
        store.left(.locked, at: start.addingTimeInterval(10 * 60))
        store.left(.asleep, at: start.addingTimeInterval(11 * 60))
        store.returned(from: .asleep, at: start.addingTimeInterval(20 * 60))
        store.returned(from: .locked, at: start.addingTimeInterval(21 * 60))
        #expect(store.period == .monthly)
        store.returned(from: .inactive, at: start.addingTimeInterval(30 * 60))
        #expect(store.period == .fortnightly)
        #expect(store.spendingRange == .payCycle)
    }

    @Test func aShortOverlappingAbsenceKeepsTheChoices() {
        let store = switched()
        store.left(.locked, at: start)
        store.left(.asleep, at: start.addingTimeInterval(60))
        store.returned(from: .asleep, at: start.addingTimeInterval(20 * 60))
        store.returned(from: .locked, at: start.addingTimeInterval(30 * 60 - 1))
        #expect(store.period == .monthly)
    }

    @Test func aPayCycleRangePlansOverThePayCycle() {
        #expect(SpendingRange.payCycle.planPeriod(payCycle: .weekly) == .weekly)
        #expect(SpendingRange.calendarMonth.planPeriod(payCycle: .weekly) == .monthly)
    }
}

#if os(macOS)
    import AppKit

    @MainActor
    @Suite struct AbsenceObserverTests {
        private final class Clock { var now = Date(timeIntervalSince1970: 1_796_000_000) }
        private let clock = Clock()
        private let store = ViewPeriodStore()
        private let app = NotificationCenter()
        private let workspace = NotificationCenter()
        private let observer: AbsenceObserver

        init() {
            observer = AbsenceObserver(store: store, now: { [clock] in clock.now })
            observer.start(app: app, workspace: workspace)
            store.period = .monthly
        }

        @Test(arguments: [(29.0, PlanPeriod.monthly), (30.0, .fortnightly)])
        func sleepingWithTheAppInFrontIsAway(minutes: Double, expected: PlanPeriod) {
            workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
            clock.now += minutes * 60
            workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
            #expect(store.period == expected)
        }

        @Test(arguments: [(29.0, PlanPeriod.monthly), (30.0, .fortnightly)])
        func aLockedScreenIsAway(minutes: Double, expected: PlanPeriod) {
            observer.locked()
            clock.now += minutes * 60
            observer.unlocked()
            #expect(store.period == expected)
        }

        @Test func wakingToALockedScreenIsStillAway() {
            observer.locked()
            workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
            clock.now += 10 * 60
            workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
            clock.now += 20 * 60
            #expect(store.period == .monthly)
            observer.unlocked()
            #expect(store.period == .fortnightly)
        }

        @Test func sleepingBehindAnotherAppIsTimedFromLeavingTheApp() {
            app.post(name: NSApplication.didResignActiveNotification, object: nil)
            clock.now += 20 * 60
            workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
            clock.now += 5 * 60
            workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
            clock.now += 5 * 60
            #expect(store.period == .monthly)
            app.post(name: NSApplication.didBecomeActiveNotification, object: nil)
            #expect(store.period == .fortnightly)
        }
    }
#endif

@Suite struct PlanPeriodTests {
    @Test func namesEachPeriod() {
        #expect(PlanPeriod.allCases.map(\.label) == ["Week", "Fortnight", "Month"])
        #expect(PlanPeriod.allCases.map(\.title) == ["Weekly", "Fortnightly", "Monthly"])
        #expect(PlanPeriod.allCases.map(\.suffix) == ["/ wk", "/ fn", "/ mo"])
    }

    @Test func anAmountStoredPerFortnightSpreadsOverTheYear() {
        let amounts = BudgetSummary.Amounts(perFortnight: 100_00)
        #expect(PlanPeriod.allCases.map(amounts.cents) == [50_00, 100_00, 216_67])
        #expect(amounts.annualCents == 2600_00)
    }

    /// Weekly rounding ties two lines the fortnightly figure separates.
    @Test func amountSortKeepsItsOrderInEveryPeriod() {
        func row(_ id: String, fortnightly: Int64, _ period: PlanPeriod) -> BudgetLineRow {
            BudgetLineRow(
                id: id, name: id, amountCents: 0, cadence: "", fortnightlyCents: fortnightly,
                periodCents: BudgetSummary.Amounts(perFortnight: fortnightly).cents(in: period),
                period: period, route: nil)
        }
        for period in PlanPeriod.allCases {
            let rows = [row("b", fortnightly: 4, period), row("a", fortnightly: 3, period)]
            let sort = BudgetLineSort(key: .amount, direction: .asc)
            #expect(BudgetPresentation.sorted(rows, by: sort).map(\.id) == ["a", "b"])
        }
    }
}
