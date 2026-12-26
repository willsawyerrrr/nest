import Foundation
import Testing

@testable import Nest

@Suite struct GoalBudgetLineFormTests {
    private func goal(planned: String) throws -> SavingsGoal {
        try JSONDecoder().decode(
            SavingsGoal.self,
            from: Data(
                """
                {"id":"g1","household_id":"h","created_at":"2026-01-01T00:00:00Z",\
                "updated_at":"2026-01-01T00:00:00Z","name":"Car","target_amount_cents":500000,\
                "current_balance_cents":100000,"target_date":null,"annual_interest_bps":null,\
                "linked_account_id":null,"planned_contribution_cents":\(planned),"queue_position":null}
                """.utf8))
    }

    @Test func seedsASavingsLineLinkedToTheGoalAtItsPlannedContribution() throws {
        let form = BudgetLineFormState(funding: try goal(planned: "7500"), today: "2026-06-01", rates: [])
        let input = try #require(form.input)
        #expect(input.lineGroup == .savings)
        #expect(input.name == "Car")
        #expect(input.goalId == "g1")
        #expect(input.amountCents == 75_00)
        #expect(input.frequency == .fortnightly)
        #expect(input.startsOn == "2026-06-01")
    }

    @Test func aGoalWithNoPlannedContributionWaitsForAnAmount() throws {
        var form = BudgetLineFormState(funding: try goal(planned: "null"), today: nil, rates: [])
        #expect(form.amount.isEmpty)
        #expect(form.input == nil)
        form.amount = "50"
        #expect(form.input?.amountCents == 50_00)
    }

    @Test func offersOnlyTheGroupsThatLinkAGoal() {
        #expect(Set(BudgetLineFormState.goalGroups) == [.savings, .investments])
    }
}
