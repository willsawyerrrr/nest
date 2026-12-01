import Foundation

/// The engine's `SpendFortnightInput`: the inflows placing the pay cycle, today
/// and how many fortnights to step from it.
struct SpendFortnightInput: Encodable, Sendable {
    struct PayCycleInflow: Encodable, Sendable {
        let type: InflowType
        let paidOn: String?
        let payAnchorDate: String?

        init(_ inflow: Inflow) {
            type = inflow.type
            paidOn = inflow.paidOn
            payAnchorDate = inflow.payAnchorDate
        }

        enum CodingKeys: String, CodingKey {
            case type
            case paidOn = "paid_on"
            case payAnchorDate = "pay_anchor_date"
        }

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(type, forKey: .type)
            try container.encode(paidOn, forKey: .paidOn)
            try container.encode(payAnchorDate, forKey: .payAnchorDate)
        }
    }

    let inflows: [PayCycleInflow]
    let today: String
    let offset: Int
}

/// The Budget screen's spend: each period's spend per target, as it arrives.
struct BudgetSpend: Equatable, Sendable {
    let periods: BudgetSpendPeriods
    var byPeriod: [SpendPeriod: TargetSpend] = [:]

    /// The spend over `window`'s period, once read.
    func spend(_ window: SpendWindow) -> TargetSpend? { byPeriod[periods.period(window)] }

    var yearToDate: TargetSpend? { byPeriod[periods.yearToDate] }
}
