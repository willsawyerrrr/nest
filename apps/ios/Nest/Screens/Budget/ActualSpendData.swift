import Foundation

/// The budget's actual spend: each period's spend per target, as it arrives.
struct BudgetSpend: Equatable, Sendable {
    let periods: BudgetSpendPeriods
    var byPeriod: [SpendPeriod: TargetSpend] = [:]

    /// The spend over `window`'s period, once read.
    func spend(_ window: SpendWindow) -> TargetSpend? { byPeriod[periods.period(window)] }

    var yearToDate: TargetSpend? { byPeriod[periods.yearToDate] }
}
