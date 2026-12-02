import SwiftUI

/// The native payee setup route (`/transactions/payees`): the past three months
/// of spending grouped by payee, largest first. Sending a payee to a budget
/// item, the member's own allowance or Not budgeted makes a rule for exactly
/// that payee, applied over those months; a payee members keep sending to one
/// target offers that rule. Payees rules already place are listed apart, and
/// Rule order opens the household's rules in the order they are tried.
struct PayeeSetupScreen: View {
    @State private var model: PayeeSetupViewModel

    init(model: PayeeSetupViewModel = PayeeSetupViewModel()) {
        _model = State(initialValue: model)
    }

    var body: some View {
        ScreenStateView(state: model.state, retry: { Task { await model.retry() } }) { presentation in
            PayeeSetupContentView(model: model, presentation: presentation)
        }
        .task { await model.load() }
    }
}

private struct PayeeSetupContentView: View {
    let model: PayeeSetupViewModel
    let presentation: PayeeSetupPresentation
    @State private var showingOrder = false

    var body: some View {
        NestPageSection(
            title: "Payees",
            intro:
                "The past three months of spending by payee, largest first. Send a payee somewhere to make a rule for it, applied to those months too. A choice made on a transaction still beats every rule."
        ) {
            SpendRuleOrderButton { showingOrder = true }
            NestCard(padding: NestSpacing.sm) {
                VStack(alignment: .leading, spacing: NestSpacing.xs) {
                    NestSectionHeader(title: "To sort")
                    if presentation.toSort.isEmpty {
                        NestEmptyState(text: "Every payee is sorted.")
                    }
                    ForEach(presentation.toSort) { row in
                        PayeeRowView(row: row, choices: presentation.choices, model: model)
                    }
                }
            }
            if !presentation.sorted.isEmpty {
                NestCard(padding: NestSpacing.sm) {
                    VStack(alignment: .leading, spacing: NestSpacing.xs) {
                        NestSectionHeader(title: "Sorted by rules")
                        ForEach(presentation.sorted) { row in
                            PayeeSummary(row: row)
                        }
                    }
                }
            }
        }
        .sheet(isPresented: $showingOrder, onDismiss: { Task { await model.load() } }) {
            SpendRuleOrderSheet()
        }
    }
}

private struct PayeeSummary: View {
    let row: PayeeSetupRow

    var body: some View {
        HStack(alignment: .top, spacing: NestSpacing.xs) {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.payee).font(.system(size: 14, weight: .semibold)).foregroundStyle(NestColor.text)
                    .lineLimit(1)
                Text(row.detail).font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            MoneyText(cents: row.spentCents, colouring: false)
                .font(.system(size: 14, weight: .semibold))
        }
        .accessibilityElement(children: .combine)
    }
}

/// A payee still counting automatically: its spend, where it counts, a Send to
/// menu, and any suggested rule.
private struct PayeeRowView: View {
    let row: PayeeSetupRow
    let choices: [SpendChoiceSection]
    let model: PayeeSetupViewModel

    @State private var saving = false
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: NestSpacing.xs) {
            PayeeSummary(row: row)
            HStack(spacing: FormMetric.xs) {
                SpendTargetMenu(choices: choices, current: nil, label: "Send to…") { target in
                    if let target { run { await model.send(row.payee, to: target) } }
                }
                .disabled(saving)
                .accessibilityLabel("Send \(row.payee) to")
                if saving { ProgressView().controlSize(.small) }
            }
            if let suggestion = row.suggestion {
                RuleSuggestionView(
                    text:
                        "You’ve sent \(row.payee) to \(suggestion.name) \(suggestion.count) times. Always send it there?",
                    disabled: saving,
                    onAccept: { run { await model.send(row.payee, to: suggestion.target) } },
                    onDismiss: {
                        run {
                            await model.dismissSuggestion(row.payee, target: suggestion.target)
                            return nil
                        }
                    })
            }
            if let failure { FormError(message: failure) }
        }
        .padding(.vertical, 4)
        .accessibilityIdentifier("payee-row")
    }

    private func run(_ action: @escaping () async -> String?) {
        saving = true
        failure = nil
        Task {
            failure = await action()
            saving = false
        }
    }
}
