import SwiftUI

/// The native Spending route: actual spend against the plan for the pay
/// cycle or calendar month shown. Each group shows its spend over it, each item and
/// allowance its spend over its own cadence and the year to date, beside Not
/// budgeted's total and each target's spend rules. An earlier span lists
/// the items in the plan then. The plan itself is edited on Budget.
struct SpendingScreen: View {
    @State private var model: BudgetViewModel
    @State private var spend: ActualSpendViewModel
    private let planning = PlanningStore.shared

    init(
        model: BudgetViewModel = BudgetViewModel(),
        spend: ActualSpendViewModel = ActualSpendViewModel()
    ) {
        _model = State(initialValue: model)
        _spend = State(initialValue: spend)
    }

    var body: some View {
        ScreenStateView(state: model.state, retry: { Task { await model.retry() } }) { content in
            SpendingContentView(
                model: model, spend: spend,
                presentation: BudgetPresentation(
                    content: content, period: spend.planPeriod, range: spend.range,
                    viewing: spend.viewing))
        }
        .task(id: planning.revision) { await model.load() }
        .task(id: spend.request) { await spend.load() }
    }
}

/// The target whose spend rules are open, and the sheet's title.
struct SpendRulesTarget: Identifiable {
    let target: SpendTarget
    let title: String
    var id: SpendTarget { target }
}

struct SpendingContentView: View {
    let model: BudgetViewModel
    let spend: ActualSpendViewModel
    let presentation: BudgetPresentation

    @State private var search = ""
    @State private var rules: SpendRulesTarget?

    private var searching: Bool { !search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private var spendPresentation: BudgetSpendPresentation? {
        spend.spend.map {
            BudgetSpendPresentation(presentation: presentation, spend: $0, isCurrent: spend.isCurrent)
        }
    }

    var body: some View {
        NestPageSection(title: "Spending") {
            PlanningBanner()
            ActualSpendBar(model: spend, notBudgeted: spendPresentation?.notBudgeted) {
                rules = SpendRulesTarget(target: .notBudgeted, title: "Not budgeted rules")
            }
            BudgetSearchField(text: $search)
            SortBar(sort: Bindable(model).lineSort)
            ForEach(presentation.groups(search: search, sort: model.lineSort)) { section in
                BudgetGroupCard(section: section) {
                    if let spend = spendPresentation?.group(section) {
                        GroupSpendLine(title: section.title, spend: spend)
                    }
                    if section.group == .discretionary && !searching {
                        ForEach(presentation.allowances) { allowanceRow($0) }
                    }
                } lines: {
                    if !searching && section.lines.isEmpty {
                        NestEmptyState(text: presentation.emptyText(section))
                    }
                    ForEach(section.lines) { row in
                        SpendingRow(
                            title: row.name, note: row.lifespanNote,
                            spend: spendPresentation?.line(id: row.id),
                            onRules: row.isLive && !row.isManagedInUp
                                ? rulesAction(.budgetLine(row.id), title: row.name) : nil)
                    }
                }
            }
        }
        .sheet(item: $rules, onDismiss: { spend.refresh() }) { rules in
            SpendRulesSheet(target: rules.target, title: rules.title)
        }
        .onChange(of: presentation.content.rows.budgetLines) { spend.refresh() }
    }

    /// An allowance's spend; only the member's own opens Allowance and takes rules.
    private func allowanceRow(_ row: AllowanceRow) -> some View {
        SpendingRow(
            title: row.title, spend: spendPresentation?.allowance(of: row.memberID),
            route: row.isOwn ? .allowance : nil,
            onRules: row.isOwn ? rulesAction(.allowance(row.memberID), title: row.title) : nil)
    }

    /// Opens `target`'s spend rules; withheld in planning mode, whose lines may not exist yet.
    private func rulesAction(_ target: SpendTarget, title: String) -> (() -> Void)? {
        model.isPlanning
            ? nil : { rules = SpendRulesTarget(target: target, title: "Rules for \(title)") }
    }
}

/// One item or allowance on the Spending screen: its name (opening `route`, when
/// given) with any start or stop day, its spend rules, and its actual spend.
private struct SpendingRow: View {
    let title: String
    var note: String?
    let spend: ActualSpendPresentation.ItemSpend?
    var route: Route?
    let onRules: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: NestSpacing.xxs) {
            HStack(spacing: NestSpacing.xs) {
                if let route {
                    NavigationLink(value: route) {
                        HStack(spacing: NestSpacing.xxs) {
                            name
                            Image(systemName: "chevron.right").font(.caption)
                                .foregroundStyle(NestColor.dimmedText)
                        }
                    }
                    .buttonStyle(.plain)
                } else {
                    name
                }
                Spacer(minLength: NestSpacing.xs)
                if let onRules {
                    RulesButton(label: "Rules for \(title)", action: onRules)
                }
            }
            .frame(minHeight: 28)
            if let spend { ItemSpendLine(title: title, spend: spend) }
        }
        .padding(.vertical, NestSpacing.xxs)
        .accessibilityIdentifier("spending-row")
    }

    private var name: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title).font(NestFont.body).foregroundStyle(NestColor.text)
            if let note {
                Text(note).font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
            }
        }
    }
}
