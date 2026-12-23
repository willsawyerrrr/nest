import Testing

@testable import Nest

@Suite struct BufferPhrasingTests {
    private func buffer(_ cents: Int, _ cadence: PlanPeriod = .fortnightly) -> CycleAmount {
        CycleAmount(cents: cents, cadence: cadence, fortnightlyCents: 0)
    }

    @Test func namesThePayCycle() {
        #expect(
            BufferPhrasing.spokenSummary(buffer(250_00, .weekly))
                == "Your weekly buffer is $250.00 after saving."
        )
        #expect(
            BufferPhrasing.spokenSummary(buffer(-1_083_33, .monthly))
                == "Your monthly plan is over budget by $1,083.33 after saving."
        )
    }

    @Test func speaksAPositiveBufferAsMoneyAfterSaving() {
        #expect(
            BufferPhrasing.spokenSummary(buffer(1_234_56))
                == "Your fortnightly buffer is $1,234.56 after saving."
        )
    }

    @Test func speaksANegativeBufferAsOverBudget() {
        #expect(
            BufferPhrasing.spokenSummary(buffer(-50_00))
                == "Your fortnightly plan is over budget by $50.00 after saving."
        )
    }

    @Test func speaksAZeroBufferAsThePositiveCase() {
        #expect(
            BufferPhrasing.spokenSummary(buffer(0))
                == "Your fortnightly buffer is $0.00 after saving."
        )
    }

    @Test func formatsCentsAsAustralianDollarsToTwoPlaces() {
        #expect(BufferPhrasing.currency(0) == "$0.00")
        #expect(BufferPhrasing.currency(7) == "$0.07")
        #expect(BufferPhrasing.currency(2_00) == "$2.00")
        #expect(BufferPhrasing.currency(1_000_000_00) == "$1,000,000.00")
    }
}
