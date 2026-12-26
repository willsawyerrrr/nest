import SwiftUI

extension BudgetLineFormState {
    /// The groups whose lines can fund a goal.
    static let goalGroups = BudgetGroup.allCases.filter(linksGoal)

    /// A new Savings line funding `goal`: named after it and linked to it, at its
    /// planned fortnightly contribution where it has one.
    init(funding goal: SavingsGoal, today: String?, rates: [ExchangeRate]) {
        self.init(defaultGroup: .savings, today: today, rates: rates)
        name = goal.name
        goalId = goal.id
        amount = InflowFormState.dollars(goal.plannedContributionCents)
    }
}

/// The budget line form opened from a goal, adding an item that funds it. It loads
/// the budget's rows itself and saves through `BudgetViewModel`, so planning mode
/// keeps the item in the sandbox.
struct GoalBudgetLineForm: View {
    let goal: SavingsGoal
    let onSaved: () async -> Void
    let onCancel: () -> Void

    @State private var model = BudgetViewModel()

    var body: some View {
        Group {
            switch model.state {
            case .loading:
                ProgressView().frame(maxWidth: .infinity).padding(NestSpacing.md)
            case .failed(let error):
                ErrorView(
                    title: "Couldn't load", message: error.userMessage,
                    onRetry: { Task { await model.retry() } })
            case .loaded(let content, _, _):
                BudgetLineFormView(
                    form: BudgetLineFormState(
                        funding: goal, today: model.today, rates: content.rows.exchangeRates),
                    goals: content.rows.savingsGoals.map { ($0.id, $0.name) }, accounts: [],
                    groups: BudgetLineFormState.goalGroups,
                    onSubmit: { input in
                        try await model.createLine(input)
                        await onSaved()
                    },
                    onCancel: onCancel)
            }
        }
        .task { await model.load() }
    }
}
