import SwiftUI

/// A money figure that reads `was → now (±change)` when planning mode has moved
/// it, and as a plain figure otherwise. Each amount stays whole: the change, then
/// the new figure, move to lines of their own when the row is too narrow.
struct ComparedAmount: View {
    let baselineCents: Int?
    let proposedCents: Int
    var colouring = true
    /// How the lines align when the comparison takes more than one.
    var alignment = HorizontalAlignment.trailing

    var body: some View {
        if let baselineCents, baselineCents != proposedCents {
            let delta = proposedCents - baselineCents
            let was = Text(MoneyFormat.cents(baselineCents)).monospacedDigit()
                .foregroundStyle(NestColor.dimmedText)
            let now = HStack(spacing: NestSpacing.xxs) {
                Image(systemName: "arrow.right").foregroundStyle(NestColor.dimmedText)
                MoneyText(cents: proposedCents, colouring: colouring)
            }
            let change = Text("(\(delta > 0 ? "+" : "")\(MoneyFormat.cents(delta)))").monospacedDigit()
                .foregroundStyle(MoneySign(cents: delta).color ?? NestColor.dimmedText)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: NestSpacing.xxs) {
                    was
                    now
                    change
                }
                VStack(alignment: alignment, spacing: 0) {
                    HStack(spacing: NestSpacing.xxs) {
                        was
                        now
                    }
                    change
                }
                VStack(alignment: alignment, spacing: 0) {
                    was
                    now
                    change
                }
            }
            .lineLimit(1)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(
                "\(MoneyFormat.cents(baselineCents)) becomes \(MoneyFormat.cents(proposedCents)), a change of \(MoneyFormat.cents(delta))"
            )
        } else {
            MoneyText(cents: proposedCents, colouring: colouring)
        }
    }
}

/// A standing reminder shown while planning mode is on, linking to its review.
struct PlanningBanner: View {
    private let planning = PlanningStore.shared

    var body: some View {
        if planning.isActive {
            NestCard {
                HStack(spacing: NestSpacing.sm) {
                    NestPill(text: "Planning mode", tone: .warning)
                    Text("Changes stay on this device until you save them.")
                        .font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
                    Spacer(minLength: NestSpacing.xs)
                    NavigationLink("Review", value: Route.planning)
                }
            }
            .accessibilityIdentifier("planning-banner")
        }
    }
}
