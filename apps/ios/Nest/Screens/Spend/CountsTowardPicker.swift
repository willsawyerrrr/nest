import SwiftUI

/// "Counts toward": where a transaction's spend counts and why, picking an item
/// live on its posting day, the member's own allowance or Not budgeted as their
/// choice, or Automatic to return it to rules and the default. A pick saves at once.
struct CountsTowardPicker: View {
    let countsToward: CountsToward
    let onChoose: (SpendTarget?) async -> String?

    @State private var saving = false
    @State private var failure: String?

    var body: some View {
        LabelledField(label: "Counts toward", description: countsToward.detail) {
            HStack(spacing: FormMetric.xs) {
                Menu {
                    if countsToward.isChosen {
                        Button("Automatic") { choose(nil) }
                    }
                    ForEach(countsToward.choices) { section in
                        Section(section.title) {
                            ForEach(section.choices) { choice in
                                Button {
                                    choose(choice.target)
                                } label: {
                                    if choice.target == countsToward.current {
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
                        Text(countsToward.name).font(.system(size: 14)).foregroundStyle(NestColor.text)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.up.chevron.down").font(.system(size: 11))
                            .foregroundStyle(NestColor.dimmedText)
                    }
                    .padding(.horizontal, FormMetric.sm)
                    .frame(minHeight: 36)
                    .outlined()
                }
                .buttonStyle(.plain)
                .disabled(saving)
                .accessibilityLabel("Counts toward")
                .accessibilityValue(countsToward.name)
                if saving { ProgressView().controlSize(.small) }
            }
            if let failure { FormError(message: failure) }
        }
        .accessibilityIdentifier("counts-toward")
    }

    private func choose(_ target: SpendTarget?) {
        saving = true
        failure = nil
        Task {
            failure = await onChoose(target)
            saving = false
        }
    }
}
