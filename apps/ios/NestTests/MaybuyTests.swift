import Foundation
import Testing

@testable import Nest

/// An Up Maybuy as a goal and the Temporary budget item its instalments keep.
@Suite struct MaybuyTests {
    private static let stamp = "2026-01-01T00:00:00Z"

    private static func goal(
        _ status: MaybuyStatus?, id: String = "g1", name: String = "Nintendo Switch OLED",
        frequency: MaybuyInstalmentFrequency = .fortnightly
    ) -> SavingsGoal {
        SavingsGoal(
            annualInterestBps: nil, createdAt: stamp, currentBalanceCents: 134_76, householdId: "h",
            id: id, instalmentCents: status == nil ? nil : 134_75,
            instalmentFrequency: status == nil ? nil : frequency, linkedAccountId: nil,
            managedBy: status == nil ? nil : .up, maybuyStatus: status, name: name,
            ownerMemberId: nil, plannedContributionCents: nil, queuePosition: nil,
            targetAmountCents: 539_01, targetDate: status == .active ? "2027-01-12" : nil,
            updatedAt: stamp)
    }

    private static func line(
        id: String = "i", name: String = "Maybuy instalments", managedBy: LedgerSource? = .up,
        group: BudgetGroup = .temporary, account: String? = nil, goalID: String? = "g1"
    ) -> BudgetLine {
        BudgetLine(
            allowanceMemberId: nil, amountCents: 134_75, breakdownId: nil, createdAt: stamp,
            destinationAccountId: account, frequency: .fortnightly, giftRecipientMemberId: nil,
            goalId: goalID, householdId: "h", id: id, intervalCount: nil, isGiftLine: false,
            lineGroup: group, managedBy: managedBy, managementUrl: nil, name: name,
            retiredOn: group == .temporary ? "2027-01-13" : nil, startsOn: "2026-12-01",
            updatedAt: stamp)
    }

    private static func budget(
        _ lines: [BudgetLine], goals: [SavingsGoal], viewing: SpendPeriod? = nil
    ) -> BudgetPresentation {
        var rows = BudgetRows()
        rows.budgetLines = lines
        rows.savingsGoals = goals
        let amounts = BudgetSummary.Amounts(fortnightlyCents: 134_75, annualCents: 3503_50)
        let overview = BudgetOverview(
            lines: lines.map { _ in amounts },
            groups: .init(
                needs: 0, wants: 0, discretionary: 0, temporary: 134_75 * Int64(lines.count),
                savings: 0, investments: 0),
            allowances: [])
        return BudgetPresentation(
            content: BudgetContent(
                rows: rows, overview: overview, currentMemberID: "m1",
                now: ISO8601DateFormatter().date(from: "2026-12-10T02:00:00Z")!),
            viewing: viewing)
    }

    private static func goalRow(_ goal: SavingsGoal) -> GoalRow {
        GoalRow(
            id: goal.id, name: goal.name, balanceCents: 134_76, targetCents: 539_01, percent: 25,
            status: GoalStatus(label: "On track", tone: .positive), eta: [], contribution: [],
            contributionCents: 0, saverName: nil, saverDeleted: false,
            isManagedInUp: goal.isManagedInUp, isMaybuy: goal.isMaybuy)
    }

    @Test func aMaybuyIsNeverQueuedWhateverItsInstalments() {
        let rows = GoalsRows(savingsGoals: [
            Self.goal(.active), Self.goal(.paused, id: "g2"), Self.goal(.saved, id: "g3"),
            Self.goal(nil, id: "g4"),
        ])
        let (active, queued) = rows.partition(contributions: [:])
        #expect(active.map(\.id) == ["g1", "g2", "g3"])
        #expect(queued.map(\.id) == ["g4"])
        let input = rows.queueInput(contributions: [:], now: Date())
        #expect(input.active.map(\.goal.instalmentsEndOn) == ["2027-01-12", nil, nil])
    }

    @Test func namesTheInstalmentAsUpTakesIt() {
        let labels = MaybuyInstalmentFrequency.allCases.map { Self.goal(.active, frequency: $0).instalment }
        #expect(
            labels == ["$134.75 a day", "$134.75 a week", "$134.75 a fortnight", "$134.75 a month"])
        #expect(Self.goal(nil).instalment == nil)
    }

    @Test func theFormListsWhatUpSet() {
        let details = { (goal: SavingsGoal) in
            GoalsPresentation.managedDetails(goal, row: Self.goalRow(goal)).map { "\($0.label): \($0.value)" }
        }
        #expect(
            details(Self.goal(.active)) == [
                "Name: Nintendo Switch OLED", "Price: $539.01", "Instalment: $134.75 a fortnight",
                "Last instalment: 12 Jan 2027", "Balance: $134.76",
            ])
        #expect(details(Self.goal(.paused)).contains("Status: Paused"))
        #expect(details(Self.goal(.saved)).contains("Status: Saved"))
        #expect(details(Self.goal(nil)).contains("Target date: None"))
    }

    @Test func theItemNamesItsVisibleGoalAndIsMarkedManaged() throws {
        let row = try #require(
            Self.budget([Self.line()], goals: [Self.goal(.active)])
                .groups.first { $0.group == .temporary }?.lines.first)
        #expect(row.isManagedInUp && row.route == "Nintendo Switch OLED")
        #expect(
            row.subtitle == "Fortnightly · Nintendo Switch OLED · Ends 12 Jan 2027 · Managed in Up")
    }

    @Test func theItemNamesNoGoalACoMemberCannotSee() {
        #expect(Self.budget([Self.line()], goals: []).route(of: Self.line()) == nil)
        let joint = Self.line(name: "Nintendo Switch OLED")
        #expect(Self.budget([joint], goals: [Self.goal(.active)]).route(of: joint) == nil)
    }

    @Test func noPickerOffersAMaybuyOrItsItem() {
        let own = Self.line(id: "own", name: "Rent", managedBy: nil, group: .needs, goalID: nil)
        let presentation = Self.budget(
            [Self.line(), own], goals: [Self.goal(.active), Self.goal(nil, id: "g2", name: "Car")])
        #expect(presentation.goalOptions.map(\.id) == ["g2"])
        #expect(presentation.defaultCandidates(replacing: "x", on: "2026-12-10").map(\.id) == ["own"])
        let targets = SpendTargets(lines: [Self.line(), own]).choices(on: "2026-12-10")
        #expect(targets.flatMap(\.choices).map(\.target) == [.budgetLine("own"), .notBudgeted])
    }

    @Test func spendingIsHeldToThePlanBarTheInstalments() throws {
        let trip = Self.line(id: "t", name: "Trip", managedBy: nil, goalID: nil)
        let shown = SpendPeriod(periodStart: "2026-12-02", periodEnd: "2026-12-15")
        let periods = BudgetSpendPeriods(.payCycle, shown: shown, today: "2026-12-10")
        var spend = BudgetSpend(periods: periods)
        spend.byPeriod[periods.shown] = TargetSpend(rows: [])
        for viewing in [nil, shown] {
            let presentation = Self.budget([Self.line(), trip], goals: [], viewing: viewing)
            let compared = BudgetSpendPresentation(
                presentation: presentation, spend: spend, isCurrent: viewing == nil)
            #expect(compared.line(id: "i") == nil)
            #expect(compared.line(id: "t") != nil)
            let section = try #require(presentation.groups.first { $0.group == .temporary })
            #expect(section.subtotalCents == 269_50)
            #expect(compared.group(section)?.remaining == "$134.75 left")
        }
    }

    @Test func planningOffersNoWhatIfAndExplainsARefusal() {
        var rows = SummaryRows()
        rows.budgetLines = [Self.line()]
        rows.savingsGoals = [Self.goal(.active)]
        #expect(PlanningPresentation.editable(rows, on: "2026-12-10").isEmpty)
        let failure = { PlanningPresentation.saveFailure(NestError(.server, refusal: $0)) }
        #expect(failure("budget_line_managed").contains("budget item that is managed in Up"))
        #expect(failure("savings_goal_funded_by_up").contains("funds a Maybuy"))
        #expect(failure("savings_goal_managed").contains("goal that is managed in Up"))
        #expect(failure("other") == NestError(.server).userMessage)
    }

    @Test func aRefusedItemSaveSaysWhy() {
        let message = { BudgetLineFormState.failureMessage(NestError(.server, refusal: $0)) }
        #expect(message("budget_line_managed") == BudgetLifespanCopy.managedInUp)
        #expect(message("savings_goal_funded_by_up") == BudgetLifespanCopy.goalFundedByUp)
        #expect(
            BudgetLineRetireFormState.failureMessage(NestError(.server, refusal: "budget_line_managed"))
                == BudgetLifespanCopy.managedInUp)
    }
}
