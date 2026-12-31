import SwiftUI

/// A step in setting up a household, as the PWA's `getStarted`.
enum GetStartedStep: CaseIterable, Identifiable, Sendable {
    case income, budget, bank

    var id: Self { self }

    var title: String {
        switch self {
        case .income: "Add your income"
        case .budget: "Add your budget"
        case .bank: "Connect your bank"
        }
    }

    var detail: String {
        switch self {
        case .income: "Your pay and any other money coming in. Nest works out the tax."
        case .budget: "Your bills, spending and savings, to see what's left over."
        case .bank: "Optional. Brings in your balances and transactions."
        }
    }

    var route: Route {
        switch self {
        case .income: .inflows
        case .budget: .budget
        case .bank: .connections
        }
    }
}

/// How far the household is through setting up.
struct GetStarted: Equatable, Sendable {
    var done: Set<GetStartedStep>

    init(done: Set<GetStartedStep>) { self.done = done }

    /// Read from the household's own rows. A budget counts once a line has an amount,
    /// since a breakdown's or gifts' line can sit at $0.
    init(rows: SummaryRows) {
        done = []
        if !rows.inflows.isEmpty { done.insert(.income) }
        if rows.budgetLines.contains(where: { $0.amountCents > 0 }) { done.insert(.budget) }
        if rows.members.contains(where: { $0.upConnectedAt != nil }) { done.insert(.bank) }
    }

    /// Whether the checklist shows: until there is income and a budget. The bank is optional.
    var isNeeded: Bool { !done.isSuperset(of: [.income, .budget]) }
}

/// The setup checklist, each step linking to its screen.
struct GetStartedCard: View {
    let progress: GetStarted

    var body: some View {
        NestCard(padding: NestSpacing.md) {
            VStack(alignment: .leading, spacing: NestSpacing.sm) {
                VStack(alignment: .leading, spacing: NestSpacing.xxs) {
                    Text("Get started").font(NestFont.heading).foregroundStyle(NestColor.text)
                        .accessibilityAddTraits(.isHeader)
                    Text("Set these up to see where your money goes.").font(NestFont.small)
                        .foregroundStyle(NestColor.dimmedText)
                }
                ForEach(GetStartedStep.allCases) { step in
                    Divider().overlay(NestColor.border)
                    row(step, done: progress.done.contains(step))
                }
            }
        }
    }

    private func row(_ step: GetStartedStep, done: Bool) -> some View {
        NavigationLink(value: step.route) {
            HStack(spacing: NestSpacing.sm) {
                Image(systemName: done ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 20))
                    .foregroundStyle(done ? NestColor.positive : NestColor.dimmedText)
                VStack(alignment: .leading, spacing: 2) {
                    Text(step.title).font(NestFont.body.weight(.semibold))
                        .foregroundStyle(NestColor.text)
                    Text(step.detail).font(NestFont.small).foregroundStyle(NestColor.dimmedText)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: NestSpacing.xs)
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(NestColor.dimmedText)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(step.title). \(step.detail)")
        .accessibilityValue(done ? "Done" : "Not done")
        .accessibilityAddTraits(.isButton)
    }
}
