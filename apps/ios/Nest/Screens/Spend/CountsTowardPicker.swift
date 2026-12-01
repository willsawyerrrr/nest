import SwiftUI

/// "Counts toward": where a transaction's spend counts and why, picking an item
/// live on its posting day, the member's own allowance or Not budgeted as their
/// choice, or Automatic to return it to rules and the default. A pick saves at
/// once. A new payee asks where it counts and offers to make that a rule from
/// the posting day on; a payee members keep sending to one target offers that
/// rule, or to set the suggestion aside.
struct CountsTowardPicker: View {
    let countsToward: CountsToward
    let onAction: (SpendChoiceAction) async -> String?

    @State private var saving = false
    @State private var failure: String?
    @State private var makeRule = true

    var body: some View {
        LabelledField(label: "Counts toward", description: countsToward.detail) {
            if case .newPayee(let payee) = countsToward.prompt {
                Callout(title: "New payee", text: "Pick where spending at \(payee) counts.")
                Toggle("Always send \(payee) there", isOn: $makeRule)
                    .toggleStyle(.nestCheckbox)
                    .font(NestFont.caption).foregroundStyle(NestColor.text)
                    .disabled(saving)
            }
            HStack(spacing: FormMetric.xs) {
                SpendTargetMenu(
                    choices: countsToward.choices, current: countsToward.current, label: countsToward.name,
                    allowsAutomatic: countsToward.isChosen
                ) { target in
                    run(action(for: target))
                }
                .disabled(saving)
                .accessibilityLabel("Counts toward")
                .accessibilityValue(countsToward.name)
                if saving { ProgressView().controlSize(.small) }
            }
            if case .suggestRule(let payee, let target, let name, let count) = countsToward.prompt {
                RuleSuggestionView(
                    text: "You’ve sent \(payee) to \(name) \(count) times. Always send it there?",
                    disabled: saving,
                    onAccept: { run(.makeRule(payee: payee, target: target, applyFrom: nil)) },
                    onDismiss: { run(.dismissSuggestion(payee: payee, target: target)) })
            }
            if let failure { FormError(message: failure) }
        }
        .accessibilityIdentifier("counts-toward")
    }

    /// A pick as the member's choice, or for a new payee with Always send on, a
    /// rule from the posting day.
    private func action(for target: SpendTarget?) -> SpendChoiceAction {
        if case .newPayee(let payee) = countsToward.prompt, makeRule, let target {
            return .makeRule(payee: payee, target: target, applyFrom: countsToward.postedOn)
        }
        return .choose(target)
    }

    private func run(_ action: SpendChoiceAction) {
        saving = true
        failure = nil
        Task {
            failure = await onAction(action)
            saving = false
        }
    }
}

/// A menu of spend targets grouped by section, the current one checked, with
/// Automatic first when `allowsAutomatic`.
struct SpendTargetMenu: View {
    let choices: [SpendChoiceSection]
    let current: SpendTarget?
    let label: String
    var allowsAutomatic = false
    let onPick: (SpendTarget?) -> Void

    var body: some View {
        Menu {
            if allowsAutomatic {
                Button("Automatic") { onPick(nil) }
            }
            ForEach(choices) { section in
                Section(section.title) {
                    ForEach(section.choices) { choice in
                        Button {
                            onPick(choice.target)
                        } label: {
                            if choice.target == current {
                                Label(choice.name, systemImage: "checkmark")
                            } else {
                                Text(choice.name)
                            }
                        }
                    }
                }
            }
        } label: {
            HStack {
                Text(label).font(.system(size: 14)).foregroundStyle(NestColor.text).lineLimit(1)
                Spacer(minLength: 4)
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 11))
                    .foregroundStyle(NestColor.dimmedText)
            }
            .padding(.horizontal, FormMetric.sm)
            .frame(minHeight: 36)
            .outlined()
        }
        .buttonStyle(.plain)
    }
}

/// A suggested rule with Make it a rule and Not now.
struct RuleSuggestionView: View {
    let text: String
    var disabled = false
    let onAccept: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: NestSpacing.xs) {
            Text(text).font(.system(size: 12)).foregroundStyle(NestColor.info)
            HStack(spacing: FormMetric.xs) {
                Button("Make it a rule", action: onAccept).buttonStyle(ReviewButtonStyle(kind: .light))
                Button("Not now", action: onDismiss).buttonStyle(ReviewButtonStyle(kind: .outline))
            }
            .disabled(disabled)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(FormMetric.xs)
        .background(
            NestColor.info.opacity(0.12),
            in: RoundedRectangle(cornerRadius: NestRadius.md, style: .continuous))
        .accessibilityIdentifier("rule-suggestion")
    }
}
