import SwiftUI

/// The Spending screen's controls: the switch between pay cycle and calendar
/// month, the reconciled period with
/// steppers back and forward (never past the current one), the spend counting
/// toward Not budgeted, and the way into Not budgeted's rules.
struct ActualSpendBar: View {
    @Bindable var model: ActualSpendViewModel
    let notBudgeted: String?
    let onEditNotBudgetedRules: () -> Void

    var body: some View {
        NestCard(padding: NestSpacing.sm) {
            VStack(spacing: NestSpacing.xs) {
                SpendingRangeSwitch(range: $model.range)
                HStack {
                    stepper("chevron.left", label: "Previous \(model.noun)", action: model.previous)
                    Spacer(minLength: NestSpacing.xs)
                    VStack(spacing: 0) {
                        Text(ActualSpendPresentation.heading(model.noun, isCurrent: model.isCurrent))
                            .font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
                        Text(model.period.map(ActualSpendPresentation.periodLabel) ?? " ")
                            .font(.system(size: 15, weight: .semibold)).monospacedDigit()
                            .foregroundStyle(NestColor.text)
                            .accessibilityLabel(
                                "Reconciled \(model.noun) \(model.period.map(ActualSpendPresentation.periodLabel) ?? "")")
                    }
                    Spacer(minLength: NestSpacing.xs)
                    stepper("chevron.right", label: "Next \(model.noun)", action: model.next)
                        .disabled(model.isCurrent)
                }
                if model.spend?.periods.isCut == true {
                    Text(ActualSpendPresentation.cutNote)
                        .font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
                }
                HStack {
                    Text(notBudgeted ?? " ")
                        .font(NestFont.small).monospacedDigit()
                        .foregroundStyle(NestColor.dimmedText)
                    Spacer(minLength: NestSpacing.xs)
                    Button("Not budgeted rules", action: onEditNotBudgetedRules)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(NestColor.navActiveText)
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("not-budgeted-rules")
                }
                if let error = model.error {
                    Text(error.userMessage).font(NestFont.caption)
                        .foregroundStyle(NestColor.negative)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    private func stepper(_ systemImage: String, label: String, action: @escaping () -> Void)
        -> some View
    {
        Button(action: action) {
            Image(systemName: systemImage).font(.system(size: 12, weight: .semibold))
                .foregroundStyle(NestColor.text)
                .frame(width: 28, height: 28)
                .outlined()
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// An item's or allowance's spend beneath it: over its own window, and over the
/// financial year to date against what should have accrued.
struct ItemSpendLine: View {
    let title: String
    let spend: ActualSpendPresentation.ItemSpend

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            row(spend.period, spend.remaining, sign: spend.sign, label: "spent")
            if let toDate = spend.toDate, let remaining = spend.toDateRemaining {
                row(toDate, remaining, sign: spend.toDateSign, label: "spent to date")
            }
        }
        .font(NestFont.caption).monospacedDigit()
    }

    private func row(_ text: String, _ remaining: String, sign: MoneySign, label: String)
        -> some View
    {
        HStack(alignment: .firstTextBaseline) {
            Text(text).foregroundStyle(NestColor.dimmedText)
            Spacer(minLength: NestSpacing.xs)
            Text(remaining).foregroundStyle(sign.color ?? NestColor.dimmedText)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(title) \(label) \(text), \(remaining)")
    }
}

/// A group's spend beneath its planned subtotal: what was spent, and what is
/// left or by how much it went over.
struct GroupSpendLine: View {
    let title: String
    let spend: ActualSpendPresentation.GroupSpend

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(spend.spent).foregroundStyle(NestColor.dimmedText)
                .accessibilityLabel("\(title) actual spend \(spend.spent)")
            Spacer()
            Text(spend.remaining).foregroundStyle(spend.sign.color ?? NestColor.dimmedText)
                .accessibilityLabel("\(title) left to spend \(spend.remaining)")
        }
        .font(NestFont.small).monospacedDigit()
    }
}

#Preview("Actual spend bar") {
    ActualSpendBar(
        model: ActualSpendViewModel(), notBudgeted: "$45.10 not budgeted",
        onEditNotBudgetedRules: {})
        .padding()
        .background(NestColor.background)
}

#Preview("Group spend") {
    VStack {
        GroupSpendLine(
            title: "Needs",
            spend: ActualSpendPresentation.groupSpend(
                plannedCents: 500_00, spent: SpendTotals(settledCents: 400_00, pendingCents: 12_50)))
        GroupSpendLine(
            title: "Wants",
            spend: ActualSpendPresentation.groupSpend(
                plannedCents: 100_00, spent: SpendTotals(settledCents: 112_00)))
    }
    .padding()
    .background(NestColor.background)
}
