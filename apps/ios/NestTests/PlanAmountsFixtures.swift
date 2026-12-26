@testable import Nest

/// Builds engine results from the fortnightly and annual figures a test states,
/// filling the other periods from them.
extension BudgetSummary.Amounts {
    init(fortnightlyCents: Int64, annualCents: Int64) {
        self.init(
            weeklyCents: fortnightlyCents / 2, fortnightlyCents: fortnightlyCents,
            monthlyCents: annualCents / 12, annualCents: annualCents)
    }
}

extension BudgetSummary.Group {
    init(fortnightlyCents: Int64, annualCents: Int64, portion: Double) {
        self.init(
            weeklyCents: fortnightlyCents / 2, fortnightlyCents: fortnightlyCents,
            monthlyCents: annualCents / 12, annualCents: annualCents, portion: portion)
    }
}

extension BudgetOverview {
    init(
        lines: [BudgetSummary.Amounts], groups: Groups, allowances: [BudgetSummary.Allowance]
    ) {
        func amounts(_ cents: Int64) -> BudgetSummary.Amounts {
            .init(fortnightlyCents: cents, annualCents: cents * 26)
        }
        self.init(
            lines: lines, groups: groups,
            groupAmounts: .init(
                needs: amounts(groups.needs), wants: amounts(groups.wants),
                discretionary: amounts(groups.discretionary),
                temporary: amounts(groups.temporary), savings: amounts(groups.savings),
                investments: amounts(groups.investments)),
            allowances: allowances)
    }
}

extension BudgetOverview.Groups {
    /// A plan with no Temporary items.
    init(needs: Int64, wants: Int64, discretionary: Int64, savings: Int64, investments: Int64) {
        self.init(
            needs: needs, wants: wants, discretionary: discretionary, temporary: 0,
            savings: savings, investments: investments)
    }
}

extension BreakdownRollups.Total {
    init(breakdownId: String, annualCents: Int64, fortnightlyCents: Int64) {
        self.init(
            breakdownId: breakdownId, annualCents: annualCents, weeklyCents: fortnightlyCents / 2,
            fortnightlyCents: fortnightlyCents, monthlyCents: annualCents / 12)
    }
}

extension BreakdownRollups.ItemAmounts {
    init(itemId: String, fortnightlyCents: Int64) {
        self.init(
            itemId: itemId, weeklyCents: fortnightlyCents / 2, fortnightlyCents: fortnightlyCents,
            monthlyCents: fortnightlyCents * 26 / 12)
    }
}

extension InflowFortnightlies.Item {
    init(inflowId: String, fortnightlyCents: Int64?) {
        self.init(
            inflowId: inflowId, weeklyCents: fortnightlyCents.map { $0 / 2 },
            fortnightlyCents: fortnightlyCents, monthlyCents: fortnightlyCents.map { $0 * 26 / 12 })
    }
}
