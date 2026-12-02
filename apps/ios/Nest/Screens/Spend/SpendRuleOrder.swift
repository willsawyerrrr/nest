import Observation
import SwiftUI

/// One rule as the household's order lists it: where it sends spend, and its conditions in words.
struct SpendRuleOrderRow: Equatable, Sendable, Identifiable {
    let id: String
    /// `Groceries`, `Your allowance` or `Not budgeted`.
    let target: String
    /// Each condition in words: `Payee contains “Woolworths”`.
    let conditions: [String]

    init(_ rule: CurrentSpendRule, targets: SpendTargets, words: SpendRuleWords) {
        id = rule.id
        target = rule.target.map(targets.name) ?? SpendTargets.notBudgetedName
        conditions = words.describe(SpendRuleConditions(rule))
    }
}

extension SpendRulesRows {
    /// The tables behind the household's rule order.
    static var orderSources: [TableSource<SpendRulesRows>] {
        [
            .table(CurrentSpendRule.self, order: rulesOrder) { $0.rules = $1 },
            .table(UpCategory.self) { $0.categories = $1 },
            .table(AccountDirectoryEntry.self, order: [Order(column: "name")]) { $0.accounts = $1 },
            .table(BudgetLine.self) { $0.lines = $1 },
            .table(Member.self) { $0.members = $1 },
        ]
    }
}

/// What the rule order screen renders: every live rule the member can see, in the order they are tried.
struct SpendRuleOrderContent: Equatable, Sendable {
    let rows: SpendRulesRows
    let targets: SpendTargets

    var rules: [SpendRuleOrderRow] {
        let words = SpendRuleWords(categories: rows.categories, accounts: rows.accounts)
        return rows.rules.map { SpendRuleOrderRow($0, targets: targets, words: words) }
    }
}

/// Loads the household's live rules and reorders them across targets through
/// `reorder_spend_rules`, from now, reloading after each move.
@MainActor @Observable
final class SpendRuleOrderViewModel {
    private(set) var state: ScreenState<SpendRuleOrderContent> = .loading
    /// Why the last reorder failed.
    private(set) var moveFailure: String?

    private let data: NestData

    init(data: NestData = .live) {
        self.data = data
    }

    /// Streams the rows until the fresh fetch lands. Call from `.task`.
    func load() async {
        let userID = try? await data.userID()
        let stream = RowsCombiner.stream(
            initial: SpendRulesRows(), sources: SpendRulesRows.orderSources, data: data)
        do {
            for try await snapshot in stream {
                let rows = snapshot.rows
                let targets = SpendTargets(
                    lines: rows.lines, members: rows.members,
                    currentMemberID: rows.members.first { $0.userId == userID }?.id)
                state = .loaded(
                    SpendRuleOrderContent(rows: rows, targets: targets), isRefreshing: snapshot.isCached,
                    refreshError: nil)
            }
        } catch is CancellationError {
            return
        } catch {
            let failure = (NestError.from(error) as? NestError) ?? NestError(.unknown)
            if let content = state.value {
                state = .loaded(content, isRefreshing: false, refreshError: failure)
            } else {
                state = .failed(failure)
            }
        }
    }

    func retry() async {
        if state.value == nil { state = .loading }
        await load()
    }

    /// Moves the rule `id` one place earlier (`step` -1) or later (1) in the household's order.
    func move(id: String, by step: Int) async {
        guard let order = state.value?.rows.reordered(moving: id, by: step) else { return }
        moveFailure = nil
        do {
            try await data.call(
                "reorder_spend_rules", params: ["p_rule_ids": order],
                invalidating: SpendRulesViewModel.invalidated)
        } catch {
            moveFailure = SpendRuleCopy.failure(error, fallback: SpendRuleCopy.moveFailed)
        }
        await load()
    }
}

/// Every live rule the member can see in a sheet, in the order they are tried,
/// each with its target and conditions, moved up or down across targets.
struct SpendRuleOrderSheet: View {
    @State private var model: SpendRuleOrderViewModel
    @Environment(\.dismiss) private var dismiss

    init(data: NestData = .live) {
        _model = State(initialValue: SpendRuleOrderViewModel(data: data))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(SpendRuleCopy.orderTitle).font(NestFont.title).foregroundStyle(NestColor.text)
                Spacer()
                Button("Done") { dismiss() }
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(NestColor.navActiveText)
                    .buttonStyle(.plain)
            }
            .padding(NestSpacing.lg)
            ScreenStateView(state: model.state, retry: { Task { await model.retry() } }) { content in
                ScrollView {
                    VStack(alignment: .leading, spacing: NestSpacing.sm) {
                        Text(SpendRuleCopy.orderIntro).font(NestFont.small).foregroundStyle(NestColor.dimmedText)
                        if let failure = model.moveFailure { FormError(message: failure) }
                        let rules = content.rules
                        if rules.isEmpty { NestEmptyState(text: "No rules yet.") }
                        ForEach(Array(rules.enumerated()), id: \.element.id) { index, row in
                            SpendRuleRowView(
                                title: row.target, conditions: row.conditions, isFirst: index == 0,
                                isLast: index == rules.count - 1,
                                onMove: { step in Task { await model.move(id: row.id, by: step) } })
                        }
                    }
                    .padding(.horizontal, NestSpacing.lg)
                    .padding(.bottom, NestSpacing.lg)
                }
            }
        }
        .background(NestColor.background)
        .task { await model.load() }
        #if os(iOS)
            .presentationDetents([.large])
        #endif
        #if os(macOS)
            .frame(minWidth: 480, minHeight: 560)
        #endif
    }
}

/// The link opening the household's rule order.
struct SpendRuleOrderButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label(SpendRuleCopy.orderTitle, systemImage: "arrow.up.arrow.down")
        }
        .font(.system(size: 12, weight: .semibold))
        .foregroundStyle(NestColor.navActiveText)
        .buttonStyle(.plain)
        .accessibilityIdentifier("spend-rule-order")
    }
}
