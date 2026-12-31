import Foundation
import Testing

@testable import Nest

/// A household with one member budgets with plain items: no allowance surfaces.
@Suite struct SoleMemberAllowanceTests {
    private static func member(_ id: String, _ name: String, user: String) -> Member {
        Member(
            backfillReviewAnsweredAt: nil, createdAt: "", dateOfBirth: nil, email: nil, householdId: "h", id: id, name: name,
            upConnectedAt: nil, upHistoryStart: nil, upSyncFailedAt: nil, updatedAt: "", userId: user)
    }

    private static func allowance(_ memberID: String) -> MemberAllowance {
        MemberAllowance(
            amountCents: 0, createdAt: "", destinationAccountId: nil, frequency: .fortnightly,
            householdId: "h", id: "a-\(memberID)", intervalCount: nil, memberId: memberID, updatedAt: "")
    }

    private static let ada = member("m1", "Ada", user: "u1")
    private static let bo = member("m2", "Bo", user: "u2")
    private static let sole = [ada]
    private static let pair = [ada, bo]
    private static let allowances = [allowance("m1"), allowance("m2")]

    @Test func aHouseholdOfOneBudgetsWithNoAllowance() {
        #expect(MemberAllowance.budgeted([Self.allowance("m1")], members: Self.sole).isEmpty)
        #expect(MemberAllowance.budgeted(Self.allowances, members: Self.pair) == Self.allowances)
    }

    @Test func countsTowardOffersNoAllowanceInAHouseholdOfOne() {
        let choices = { (members: [Member]) in
            SpendTargets(lines: [], allowances: Self.allowances, members: members, userID: "u1")
                .choices(on: "2026-11-20").flatMap(\.choices).map(\.target)
        }
        #expect(choices(Self.sole) == [.notBudgeted])
        #expect(choices(Self.pair) == [.allowance("m1"), .notBudgeted])
    }

    @Test func theBudgetEngineReadsNoAllowanceInAHouseholdOfOne() {
        var rows = BudgetRows()
        rows.memberAllowances = [Self.allowance("m1")]
        rows.members = Self.sole
        #expect(rows.isSoleMember)
        #expect(rows.input(now: .now).allowances.isEmpty)
        rows.memberAllowances = Self.allowances
        rows.members = Self.pair
        #expect(!rows.isSoleMember)
        #expect(rows.input(now: .now).allowances.count == 2)
    }

    @Test func budgetShowsNoAllowanceAndOffersNoDrawInAHouseholdOfOne() {
        var rows = BudgetRows()
        rows.memberAllowances = [Self.allowance("m1")]
        rows.members = Self.sole
        let zero = BudgetSummary.Amounts(fortnightlyCents: 0, annualCents: 0)
        // Even an engine reporting the allowance renders nothing of it.
        let overview = BudgetOverview(
            lines: [], groups: .init(needs: 0, wants: 0, discretionary: 0, savings: 0, investments: 0),
            allowances: [.init(memberId: "m1", allowance: zero, drawn: zero, remaining: zero)])
        let presentation = BudgetPresentation(
            content: BudgetContent(rows: rows, overview: overview, currentMemberID: "m1", now: .now))
        #expect(presentation.isSoleMember)
        #expect(presentation.allowances.isEmpty)
        #expect(presentation.ownAllowance == nil)
        #expect(presentation.allowanceChoices.isEmpty)
        #expect(!BudgetLineFormState(allowances: presentation.allowanceChoices).showsAllowancePicker)
    }

    @Test func paySplitsRouteNoAllowanceInAHouseholdOfOne() {
        var rows = SplitsRows()
        rows.memberAllowances = [Self.allowance("m1")]
        rows.members = Self.sole
        #expect(rows.input(today: "2026-11-20").allowances.isEmpty)
        rows.memberAllowances = Self.allowances
        rows.members = Self.pair
        #expect(rows.input(today: "2026-11-20").allowances.count == 2)
    }

    @Test func theSoleMemberRefusalReadsAsTheFixedCopy() {
        let refused = NestError(.invalidRequest, refusal: AllowanceCopy.soleMemberRefusal)
        #expect(BudgetLineFormState.failureMessage(refused) == AllowanceCopy.soleMember)
        #expect(MemberAllowanceFormState.failureMessage(refused) == AllowanceCopy.soleMember)
        #expect(SpendRuleCopy.failure(refused) == AllowanceCopy.soleMember)
        #expect(CountsToward.failure(refused) == AllowanceCopy.soleMember)
    }
}
