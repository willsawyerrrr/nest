import SwiftUI

/// The native Allowance route: the signed-in member's allowance, how much of it
/// is drawn, left and spent, its spend rules, and the items drawn from it with
/// the PWA's add, edit and delete and each one's actual spend. With no allowance
/// it says so; a household with one member has none, and is told it budgets with
/// plain items.
struct AllowanceScreen: View {
    @State private var model: BudgetViewModel
    @State private var spend: ActualSpendViewModel
    private let planning = PlanningStore.shared
    private let periods = ViewPeriodStore.shared

    init(
        model: BudgetViewModel = BudgetViewModel(),
        spend: ActualSpendViewModel = ActualSpendViewModel()
    ) {
        _model = State(initialValue: model)
        _spend = State(initialValue: spend)
    }

    var body: some View {
        ScreenStateView(state: model.state, retry: { Task { await model.retry() } }) { content in
            AllowanceContentView(
                model: model, spend: spend,
                presentation: BudgetPresentation(content: content, period: periods.period))
        }
        .task(id: planning.revision) { await model.load() }
        .task(id: spend.request) { await spend.load() }
    }
}

struct AllowanceContentView: View {
    let model: BudgetViewModel
    let spend: ActualSpendViewModel
    let presentation: BudgetPresentation

    @State private var editingID: String?
    @State private var retiringID: String?
    @State private var changingID: String?
    @State private var adding = false
    @State private var deleting: BudgetLineRow?
    @State private var rules: SpendRulesTarget?

    private var spendPresentation: BudgetSpendPresentation? {
        spend.spend.map {
            BudgetSpendPresentation(presentation: presentation, spend: $0, isCurrent: spend.isCurrent)
        }
    }

    var body: some View {
        NestPageSection(title: presentation.ownAllowance?.title ?? "Allowance") {
            if let allowance = presentation.ownAllowance {
                PeriodSwitch()
                NestCard {
                    VStack(alignment: .leading, spacing: NestSpacing.xs) {
                        AllowanceRowView(
                            row: allowance, showsTitle: false,
                            spend: spendPresentation?.allowance(of: allowance.memberID))
                        HStack(alignment: .top) {
                            Text(BudgetPresentation.allowanceNote)
                                .font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
                            Spacer(minLength: NestSpacing.xs)
                            if !model.isPlanning {
                                RulesButton(label: "Rules for \(allowance.title)") {
                                    rules = SpendRulesTarget(
                                        target: .allowance(allowance.memberID),
                                        title: "Rules for \(allowance.title)")
                                }
                            }
                        }
                    }
                }
                NestCard {
                    VStack(alignment: .leading, spacing: NestSpacing.xs) {
                        NestSectionHeader(title: "Items") {
                            if let drawn = allowance.drawnCents {
                                Text(MoneyFormat.per(allowance.period, Int(drawn)))
                                    .font(.system(size: 15, weight: .bold)).monospacedDigit()
                                    .foregroundStyle(NestColor.text)
                            }
                        }
                        if presentation.drawnLines.isEmpty && !adding {
                            NestEmptyState(text: "Nothing drawn from your allowance yet.")
                        }
                        ForEach(presentation.drawnLines) { row in
                            if editingID == row.id, let line = presentation.line(id: row.id) {
                                form(
                                    BudgetLineFormState(
                                        initial: line, allowances: choices, today: model.today,
                                        rates: presentation.exchangeRates),
                                    onChangeFrom: model.isPlanning
                                        ? nil : { try await model.changeLine(id: row.id, from: $0, $1) }
                                ) { try await model.updateLine(id: row.id, $0) }
                            } else if changingID == row.id, let line = presentation.line(id: row.id),
                                let change = presentation.upcomingChange(to: row.id)
                            {
                                form(
                                    BudgetLineFormState(
                                        initial: change, changing: line, allowances: choices,
                                        today: model.today, rates: presentation.exchangeRates),
                                    onChangeFrom: { try await model.changeLine(id: row.id, from: $0, $1) }
                                ) { _ in }
                            } else if retiringID == row.id, row.canKeep,
                                let line = presentation.line(id: row.id)
                            {
                                BudgetLineKeepFormView(
                                    line: line, change: row.change,
                                    onSubmit: {
                                        try await model.keepLine(id: row.id)
                                        retiringID = nil
                                    },
                                    onEditChange: {
                                        retiringID = nil
                                        changingID = row.id
                                    },
                                    onCancel: { retiringID = nil })
                            } else if retiringID == row.id, let line = presentation.line(id: row.id) {
                                BudgetLineRetireFormView(
                                    form: BudgetLineRetireFormState(
                                        line: line, today: model.today, isDefault: { _ in false },
                                        defaultCandidates: { _ in [] }),
                                    onSubmit: { retirement in
                                        try await model.retireLine(id: row.id, retirement)
                                        retiringID = nil
                                    },
                                    onCancel: { retiringID = nil })
                            } else {
                                BudgetLineRowView(
                                    row: row, spend: spendPresentation?.line(id: row.id),
                                    onEdit: {
                                        adding = false
                                        retiringID = nil
                                        editingID = row.id
                                    },
                                    onRules: model.isPlanning
                                        ? nil
                                        : {
                                            rules = SpendRulesTarget(
                                                target: .budgetLine(row.id), title: "Rules for \(row.name)")
                                        },
                                    onDelete: row.hasCountedSpend ? nil : { deleting = row },
                                    onRetire: row.hasCountedSpend && row.canStop && !model.isPlanning
                                        ? {
                                            adding = false
                                            editingID = nil
                                            changingID = nil
                                            retiringID = row.id
                                        } : nil,
                                    onKeep: row.canKeep && !model.isPlanning
                                        ? {
                                            adding = false
                                            editingID = nil
                                            changingID = nil
                                            retiringID = row.id
                                        } : nil)
                            }
                        }
                        if adding {
                            form(
                                BudgetLineFormState(
                                    defaultGroup: .discretionary,
                                    defaultAllowanceMemberId: allowance.memberID,
                                    allowances: choices, today: model.today,
                                    rates: presentation.exchangeRates)
                            ) { try await model.createLine($0) }
                        } else {
                            InflowAddButton(label: "Add allowance item") {
                                editingID = nil
                                changingID = nil
                                adding = true
                            }
                            .accessibilityIdentifier("add-allowance-item")
                        }
                        Text(BudgetPresentation.overdrawGuard)
                            .font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
                            .accessibilityIdentifier("overdraw-guard")
                    }
                }
            } else {
                NestEmptyState(
                    text: presentation.isSoleMember
                        ? AllowanceCopy.soleMember : "You have no spending allowance yet.")
            }
        }
        .budgetLineDeleteAlert($deleting) { try await model.deleteLine(id: $0) }
        .sheet(item: $rules, onDismiss: { spend.refresh() }) { rules in
            SpendRulesSheet(target: rules.target, title: rules.title)
        }
        .onChange(of: presentation.content.rows.budgetLines) { spend.refresh() }
    }

    /// The signed-in member's own allowance, the one their items draw from.
    private var choices: [AllowanceChoice] { presentation.allowanceChoices }

    private func form(
        _ form: BudgetLineFormState,
        onChangeFrom: ((String, BudgetLineInput) async throws -> Void)? = nil,
        submit: @escaping (BudgetLineInput) async throws -> Void
    ) -> some View {
        BudgetLineFormView(
            form: form, goals: presentation.goalOptions, accounts: presentation.accountOptions,
            onSubmit: { input in
                try await submit(input)
                editingID = nil
                changingID = nil
                adding = false
            },
            onChangeFrom: onChangeFrom.map { change in
                { day, input in
                    try await change(day, input)
                    editingID = nil
                    changingID = nil
                }
            },
            onCancel: {
                editingID = nil
                changingID = nil
                adding = false
            })
    }
}
