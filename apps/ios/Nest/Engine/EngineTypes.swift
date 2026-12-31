import Foundation

/// A tax estimate's scalar cents figures; each `members` entry carries the same
/// figures for one member.
struct TaxEstimate: Codable, Equatable, Sendable {
    struct Member: Codable, Equatable, Sendable {
        var memberId: String
        var annualGrossCents: Int64
        var annualTaxCents: Int64
        var annualAfterTaxCents: Int64
        var helpRepaymentCents: Int64
        var balanceCents: Int64
        var medicareLevyCents: Int64
        var oneOffOffsetCents: Int64
    }

    var annualGrossCents: Int64
    var annualTaxCents: Int64
    var annualAfterTaxCents: Int64
    var annualConcessionalContributionsCents: Int64
    var annualNetConcessionalSuperCents: Int64
    var annualDeductionsCents: Int64
    var annualOneOffGrossCents: Int64
    var annualOneOffAfterTaxCents: Int64
    var weeklyGrossCents: Int64
    var fortnightlyGrossCents: Int64
    var monthlyGrossCents: Int64
    var weeklyTaxCents: Int64
    var fortnightlyTaxCents: Int64
    var monthlyTaxCents: Int64
    var weeklyAfterTaxCents: Int64
    var fortnightlyAfterTaxCents: Int64
    var monthlyAfterTaxCents: Int64
    var members: [Member]
}

/// The household's reconciled Summary; `afterSaving` is the fortnightly buffer.
struct BudgetSummary: Codable, Equatable, Sendable {
    struct Amounts: Codable, Equatable, Sendable {
        var weeklyCents: Int64
        var fortnightlyCents: Int64
        var monthlyCents: Int64
        var annualCents: Int64
    }

    /// A group's totals and its share of available fortnightly cash.
    struct Group: Codable, Equatable, Sendable {
        var weeklyCents: Int64
        var fortnightlyCents: Int64
        var monthlyCents: Int64
        var annualCents: Int64
        var portion: Double
    }

    /// A member's spending allowance reconciled against the lines drawn from it.
    struct Allowance: Codable, Equatable, Sendable {
        var memberId: String
        var allowance: Amounts
        var drawn: Amounts
        var remaining: Amounts
    }

    struct Groups: Codable, Equatable, Sendable {
        var needs: Group
        var wants: Group
        var discretionary: Group
        var temporary: Group
        var savings: Group
        var investments: Group
    }

    var oneOffCents: Int64
    var available: Amounts
    var groups: Groups
    var allowances: [Allowance]
    var outgoings: Amounts
    var savingsBlock: Amounts
    var afterOutgoing: Amounts
    var afterSaving: Amounts
    var tax: Amounts
    var salarySacrifice: Amounts
}

/// One savings goal's projected trajectory. Dates are ISO `YYYY-MM-DD`.
struct GoalProjection: Codable, Equatable, Sendable {
    var remainingCents: Int64
    var alreadyMet: Bool
    var fortnightsToTarget: Int?
    var projectedCompletionDate: String?
    var requiredFortnightlyContributionCents: Int64?
}

/// A queued goal's projection and when it starts drawing from the freed pool.
struct QueuedGoalProjection: Codable, Equatable, Sendable {
    var remainingCents: Int64
    var alreadyMet: Bool
    var fortnightsToTarget: Int?
    var projectedCompletionDate: String?
    var requiredFortnightlyContributionCents: Int64?
    var projectedStartDate: String?
}

/// The projections for a household's whole ordered goal list.
struct GoalQueueProjection: Codable, Equatable, Sendable {
    var active: [GoalProjection]
    var queued: [QueuedGoalProjection]
}

/// The breakdowns' roll-up: each breakdown's totals and each item's figure in every period.
struct BreakdownRollups: Codable, Equatable, Sendable {
    struct Total: Codable, Equatable, Sendable {
        var breakdownId: String
        var annualCents: Int64
        var weeklyCents: Int64
        var fortnightlyCents: Int64
        var monthlyCents: Int64
    }

    struct ItemAmounts: Codable, Equatable, Sendable {
        var itemId: String
        var weeklyCents: Int64
        var fortnightlyCents: Int64
        var monthlyCents: Int64
    }

    var totals: [Total]
    var items: [ItemAmounts]
}

/// An inclusive span of local calendar dates (`YYYY-MM-DD`), as `@nest/plan`'s `PayPeriod`.
struct SpendPeriod: Codable, Hashable, Sendable {
    var periodStart: String
    var periodEnd: String
}

/// One payday-to-payday period of the household's pay cycle.
struct PayCyclePeriod: Codable, Equatable, Sendable {
    var periodStart: String
    var periodEnd: String
    /// The cadence in force over the period.
    var cadence: PlanPeriod
    /// The whole turn of the cycle the period belongs to; it differs only where
    /// a change of cycle cuts the period short.
    var turn: SpendPeriod
}

/// The engine's `PayCyclePeriodInput`: the whole pay cycle history, the stored
/// inflows an unanchored cycle takes its payday from, and the periods to step.
struct PayCyclePeriodInput: Encodable, Sendable {
    let cycles: [HouseholdPayCycle]
    let inflows: [Inflow]
    let today: String
    let offset: Int
}

/// The engine's `NextPayInput`: the pay cycle history and the stored inflows an
/// unanchored cycle takes its payday from.
struct NextPayInput: Encodable, Sendable {
    let cycles: [HouseholdPayCycle]
    let inflows: [Inflow]
    let today: String
}

/// The next pay the household can still set its pay splits for.
struct NextPay: Codable, Equatable, Sendable {
    /// The day whose plan the pay funds: its payday, or today where none is confirmed.
    var day: String
    /// The cadence in force on `day`.
    var cadence: PlanPeriod
    /// The payday; `nil` while the household has confirmed none.
    var payday: String?
}

/// The engine's `PayCycleOfferInput`: an inflow and the cadence the household is on.
struct PayCycleOfferInput: Encodable, Sendable {
    let inflow: Inflow
    let cadence: PlanPeriod
}

/// The pay cycle to offer the household for an inflow; `nil` for none.
struct PayCycleOffer: Codable, Equatable, Sendable {
    var cadence: PlanPeriod?
}

/// The Budget screen's figures on a day. `lines` follow the input's order.
struct BudgetOverview: Codable, Equatable, Sendable {
    /// Fortnightly subtotals; a line drawn from an allowance counts inside the
    /// allowance, which joins Discretionary in full.
    struct Groups: Codable, Equatable, Sendable {
        var needs: Int64
        var wants: Int64
        var discretionary: Int64
        var temporary: Int64
        var savings: Int64
        var investments: Int64

        subscript(group: BudgetGroup) -> Int64 {
            switch group {
            case .needs: needs
            case .wants: wants
            case .discretionary: discretionary
            case .temporary: temporary
            case .savings: savings
            case .investments: investments
            }
        }
    }

    /// The same subtotals in every period.
    struct GroupAmounts: Codable, Equatable, Sendable {
        var needs: BudgetSummary.Amounts
        var wants: BudgetSummary.Amounts
        var discretionary: BudgetSummary.Amounts
        var temporary: BudgetSummary.Amounts
        var savings: BudgetSummary.Amounts
        var investments: BudgetSummary.Amounts
    }

    var lines: [BudgetSummary.Amounts]
    var groups: Groups
    var groupAmounts: GroupAmounts
    var allowances: [BudgetSummary.Allowance]
}

/// A member's whole tax breakdown, as `@nest/tax` computes it.
struct TaxBreakdown: Codable, Equatable, Sendable {
    var taxableIncomeCents: Int
    var incomeForSurchargeCents: Int
    var incomeTaxCents: Int
    var litoOffsetCents: Int
    var oneOffOffsetCents: Int
    var medicareLevyCents: Int
    var medicareLevySurchargeCents: Int
    var helpRepaymentCents: Int
    var division293Cents: Int
    var totalLiabilityCents: Int
    var paygWithheldCents: Int
    var balanceCents: Int
    var repaymentIncomeCents: Int
}

/// One member's estimate and tax breakdown.
struct TaxMemberFigures: Codable, Equatable, Sendable {
    var memberId: String
    var annualGrossCents: Int
    var annualConcessionalContributionsCents: Int
    var annualDeductionsCents: Int
    var annualTaxCents: Int
    var annualAfterTaxCents: Int
    var annualOneOffGrossCents: Int
    var annualNetCapitalGainCents: Int
    var weeklyGrossCents: Int
    var fortnightlyGrossCents: Int
    var monthlyGrossCents: Int
    var weeklyTaxCents: Int
    var fortnightlyTaxCents: Int
    var monthlyTaxCents: Int
    var weeklyAfterTaxCents: Int
    var fortnightlyAfterTaxCents: Int
    var monthlyAfterTaxCents: Int
    var employmentTerminationCents: Int
    var breakdown: TaxBreakdown
}

/// The household's estimate and each member's.
struct TaxHouseholdFigures: Codable, Equatable, Sendable {
    var annualGrossCents: Int
    var annualTaxCents: Int
    var annualAfterTaxCents: Int
    var annualOneOffGrossCents: Int
    var weeklyGrossCents: Int
    var fortnightlyGrossCents: Int
    var monthlyGrossCents: Int
    var weeklyTaxCents: Int
    var fortnightlyTaxCents: Int
    var monthlyTaxCents: Int
    var weeklyAfterTaxCents: Int
    var fortnightlyAfterTaxCents: Int
    var monthlyAfterTaxCents: Int
    var members: [TaxMemberFigures]
}

/// A member's super contribution-cap status.
struct SuperCapFigures: Codable, Equatable, Sendable {
    var concessionalCents: Int
    var concessionalCapCents: Int
    var concessionalOverCap: Bool
    var nonConcessionalCents: Int
    var nonConcessionalCapCents: Int
    var nonConcessionalOverCap: Bool
    var coContributionCents: Int
}

/// A member's HELP/HECS payoff projection and its one-line summary.
struct HelpPayoffFigures: Codable, Equatable, Sendable {
    var paidOffFinancialYear: Int?
    var yearsToPayOff: Int?
    var summary: String
}

/// What the estimate screens show about a member beyond the estimate itself.
struct TaxMemberExtras: Codable, Equatable, Sendable {
    var memberId: String
    var capSummary: SuperCapFigures?
    var helpPayoff: HelpPayoffFigures?
    var projectedInterestCents: Int
    var payslipCount: Int
}

/// The Tax estimate and EOFY screens' figures.
struct TaxScreenFigures: Codable, Equatable, Sendable {
    /// The cents-per-unit rates a distance or hours deduction is claimed at.
    struct DeductionRates: Codable, Equatable, Sendable {
        var centsPerKm: Double
        var centsPerHour: Double
    }

    var financialYear: Int
    /// Every financial year with a published tax config, most recent first.
    var availableFinancialYears: [Int]
    var deductionRates: DeductionRates
    var estimate: TaxHouseholdFigures
    var baseline: TaxHouseholdFigures?
    var memberExtras: [TaxMemberExtras]
}

/// A salary-sacrifice what-if's result.
struct SalarySacrificeResult: Codable, Equatable, Sendable {
    var additionalConcessionalCents: Int
    var taxSavedCents: Int
    var contributionsTaxCents: Int
    var netToSuperCents: Int
    var takeHomeChangeCents: Int
    var division293DeltaCents: Int
}

/// The family Medicare levy surcharge as if no member held hospital cover.
struct FamilyMlsFigures: Codable, Equatable, Sendable {
    var combinedIncomeForSurchargeCents: Int
    var tierRate: Double
    var thresholdCents: Int
    var perMemberSurchargeCents: [Int]
    var totalSurchargeCents: Int
}

/// The Medicare levy surcharge family-income test.
struct MlsTestFigures: Codable, Equatable, Sendable {
    struct Next: Codable, Equatable, Sendable {
        var floorCents: Int
        var distanceCents: Int
    }

    struct Member: Codable, Equatable, Sendable {
        var memberId: String
        var incomeForMlsCents: Int
        var surchargeCents: Int
    }

    var familyIncomeCents: Int
    var dependentChildren: Int
    var tier: Int
    var rate: Double
    var currentFloorCents: Int?
    var next: Next?
    var liable: Bool
    var totalSurchargeCents: Int
    var members: [Member]
}

/// The household's combined year figures with the MLS test.
struct HouseholdYearFigures: Codable, Equatable, Sendable {
    struct Member: Codable, Equatable, Sendable {
        var memberId: String
        var grossIncomeCents: Int
        var netCapitalGainCents: Int
        var deductionsCents: Int
        var taxableIncomeCents: Int
        var taxCents: Int
        var concessionalSuperCents: Int
        var afterTaxCents: Int
    }

    var members: [Member]
    var grossIncomeCents: Int
    var netCapitalGainCents: Int
    var deductionsCents: Int
    var taxableIncomeCents: Int
    var taxCents: Int
    var concessionalSuperCents: Int
    var afterTaxCents: Int
    var mls: MlsTestFigures
}

/// The Pay splits routing: accounts in routing order, with their exact fortnightly
/// totals and the budget lines behind them.
struct PaySplitRoutes: Codable, Equatable, Sendable {
    struct Line: Codable, Equatable, Sendable {
        var id: String
        var name: String
        var weeklyCents: Int
        var fortnightlyCents: Int
        var monthlyCents: Int
    }

    struct Account: Codable, Equatable, Sendable {
        var accountId: String
        var weeklyCents: Int
        var fortnightlyCents: Int
        var monthlyCents: Int
        var lines: [Line]
    }

    struct Unassigned: Codable, Equatable, Sendable {
        var weeklyCents: Int
        var fortnightlyCents: Int
        var monthlyCents: Int
    }

    var accounts: [Account]
    var unassigned: Unassigned
}

/// How an expectation is measured, as `@nest/plan` names the bases.
enum ExpectationBasis: String, Codable, Sendable {
    case cadence
    case partCycle = "part_cycle"
    case calendarDays = "calendar_days"
    case occasional
    case oneOff = "one_off"
}

/// Why an expectation is a share of a pay period.
enum PartCycleReason: String, Codable, Sendable {
    case partPeriod = "part_period"
    case inflowDates = "inflow_dates"
}

/// One payslip measured against the plan: each expected figure beside its variance
/// (actual less expected), positive when the slip reported more than the plan.
struct PayslipVariance: Codable, Equatable, Sendable {
    /// One inflow's share of an itemised slip.
    struct LineGroup: Codable, Equatable, Sendable {
        var sourceInflowId: String?
        var labels: [String]
        var actualCents: Int64
        var expectedCents: Int64?
        var varianceCents: Int64?
        var basis: ExpectationBasis
        var partCycleReason: PartCycleReason?
    }

    /// One tax component's share of a slip's tax.
    struct TaxGroup: Codable, Equatable, Sendable {
        var component: PayslipTaxComponent
        var labels: [String]
        var actualCents: Int64
        var expectedCents: Int64
        var varianceCents: Int64
    }

    var basis: ExpectationBasis
    var partCycleReason: PartCycleReason?
    var cadenceInflowId: String?
    var periodDays: Int
    var cadencePeriodDays: Int?
    var financialYearDays: Int
    var expectedGrossCents: Int64?
    var grossVarianceCents: Int64?
    var grossPartlyUnmeasured: Bool
    var unmeasuredGrossCents: Int64
    var lineGroups: [LineGroup]
    var unallocatedCents: Int64
    var expectedTaxWithheldCents: Int64
    var taxWithheldVarianceCents: Int64
    var taxGroups: [TaxGroup]
    var unallocatedTaxCents: Int64
    var superBaseCents: Int64
    var expectedSuperGuaranteeCents: Int64
    var expectedConcessionalCents: Int64
    var expectedSuperCents: Int64
    var actualSuperCents: Int64
    var superVarianceCents: Int64
}

/// A member's payslips measured against the plan, and their year to date.
struct PayslipsOverview: Codable, Equatable, Sendable {
    struct Totals: Codable, Equatable, Sendable {
        var grossCents: Int64
        var taxWithheldCents: Int64
        var superCents: Int64
        var salarySacrificeCents: Int64
        var payslipCount: Int
    }

    /// The running totals printed on the latest slip that carries all three.
    struct Reported: Codable, Equatable, Sendable {
        var grossCents: Int64
        var taxWithheldCents: Int64
        var superCents: Int64
    }

    /// One year-to-date figure held against the plan, over the slips whose
    /// expectation is known.
    struct Position: Codable, Equatable, Sendable {
        var actualCents: Int64
        var expectedCents: Int64?
        var varianceCents: Int64?
        var coveredCount: Int
        var payslipCount: Int
    }

    struct Positions: Codable, Equatable, Sendable {
        var gross: Position
        var taxWithheld: Position
        var `super`: Position
    }

    /// An inflow no pay period measures, measured across the year.
    struct Unmeasured: Codable, Equatable, Sendable {
        var sourceInflowId: String
        var actualCents: Int64
        var expectedCents: Int64
        var varianceCents: Int64
        var annualExpectedCents: Int64
        var asAt: String
    }

    struct SlipVariance: Codable, Equatable, Sendable {
        var payslipId: String
        var variance: PayslipVariance
    }

    struct Member: Codable, Equatable, Sendable {
        var memberId: String
        var variances: [SlipVariance]
        var totals: Totals
        var reported: Reported?
        var positions: Positions
        var unmeasured: [Unmeasured]
    }

    var members: [Member]
    /// Each slip's net corroborated against the household's Up credits; nil where it has none.
    var netPay: NetPay?
}

/// The engine's `DeductionFiguresInput`: a figure whose input is absent is zero.
struct DeductionFiguresInput: Encodable, Equatable, Sendable {
    var financialYear: Int
    var distanceKm: Double?
    var hours: Double?
    var fullAmountCents: Int?
    var workUsePercent: Double?
}

/// The Deductions form's derived figures for a financial year.
struct DeductionFigures: Codable, Equatable, Sendable {
    var centsPerKm: Double
    var maxClaimableKm: Double
    var centsPerHour: Double
    var distanceCents: Int
    var hoursCents: Int
    var apportionedCents: Int

    static let zero = DeductionFigures(
        centsPerKm: 0, maxClaimableKm: 0, centsPerHour: 0, distanceCents: 0, hoursCents: 0,
        apportionedCents: 0)
}

/// Every financial year with a published tax config, most recent first.
struct FinancialYearOptions: Codable, Equatable, Sendable {
    var available: [Int]
}

/// One grant's derived facts at an instant, in whole units and cents.
struct GrantFigures: Codable, Equatable, Sendable {
    var grantId: String
    var vested: Int
    var exercised: Int
    var sold: Int
    var held: Int
    var grossCents: Int64
    var exerciseCents: Int64
    var netCents: Int64
}

/// Every member's holdings, realised gains and oversold units, and each trade's
/// value before brokerage. Money is integer cents; prices are microdollars.
struct Portfolio: Codable, Equatable, Sendable {
    struct Holding: Codable, Equatable, Sendable {
        var ticker: String
        var units: Double
        var costBaseCents: Int64
        var averageCostMicrodollars: Int64
        var lastPriceMicrodollars: Int64
        var valueCents: Int64
    }

    struct GainsYear: Codable, Equatable, Sendable {
        var financialYear: Int
        var gainsCents: Int64
        var discountableGainsCents: Int64
        var lossesCents: Int64
        var carriedInLossesCents: Int64
        var discountCents: Int64
        var netCapitalGainCents: Int64
        var carriedForwardLossesCents: Int64
    }

    struct UnmatchedSale: Codable, Equatable, Sendable {
        var ticker: String
        var soldOn: String
        var units: Double
    }

    struct Member: Codable, Equatable, Sendable {
        var memberId: String
        var holdings: [Holding]
        var gainsByYear: [GainsYear]
        var unmatchedSales: [UnmatchedSale]
    }

    struct TradeValue: Codable, Equatable, Sendable {
        var tradeId: String
        var valueCents: Int64
    }

    var members: [Member]
    var tradeValues: [TradeValue]
}

/// The trade form's typed amounts as stored figures; `nil` where blank or not a number.
struct TradeFigures: Codable, Equatable, Sendable {
    var units: Double?
    var priceMicrodollars: Int64?
    var feeCents: Int64
}

/// The engine's `PortfolioInput`: every trade (with its columns) and the members to report.
struct PortfolioInput: Encodable, Sendable {
    let trades: [Trade]
    let memberIds: [String]
}

/// The engine's `TradeFiguresInput`: the form's typed units, price and fee.
struct TradeFiguresInput: Encodable, Sendable, Equatable {
    let units: String
    let price: String
    let fee: String
}

/// Payslips' net pay corroborated against the Up credits that carried it
/// (`@nest/plan`'s `corroborateNetPay`, in list form).
struct NetPay: Codable, Equatable, Sendable {
    /// How a slip's net stands against the credit that carried it.
    struct CreditMatch: Codable, Equatable, Sendable {
        enum Status: String, Codable, Sendable {
            case matched, differs, missing
        }

        var status: Status
        var creditId: String?
        var postedOn: String?
        var amountCents: Int64?
        /// The credit less the slip's net; nil with no credit.
        var netDifferenceCents: Int64?
        /// The credit less the plan's net; nil with no credit or no model.
        var modelledDifferenceCents: Int64?
    }

    struct SlipMatch: Codable, Equatable, Sendable {
        var payslipId: String
        var match: CreditMatch
    }

    /// One of a member's salary credits, against the pay before it.
    struct Credit: Codable, Equatable, Sendable {
        var id: String
        var postedOn: String
        var amountCents: Int64
        var payer: String
        /// The slip it carries; nil for a pay with no slip entered.
        var payslipId: String?
        var daysSincePrevious: Int?
        var cadenceDrift: Bool
        var previousDifferenceCents: Int64?
        var amountDrift: Bool
    }

    /// A member's net pay received over the year, credits most recent first.
    struct Member: Codable, Equatable, Sendable {
        var memberId: String
        var credits: [Credit]
        var receivedCents: Int64
        var payslipCount: Int
        var matchedCount: Int
        var cadenceDays: Int?
    }

    /// A salary credit attributable to no member.
    struct Candidate: Codable, Equatable, Sendable {
        var id: String
        var postedOn: String
        var amountCents: Int64
        var memberId: String?
        var payer: String
        var transactionType: String?
    }

    var byPayslip: [SlipMatch]
    var members: [Member]
    var unattributed: [Candidate]
}
