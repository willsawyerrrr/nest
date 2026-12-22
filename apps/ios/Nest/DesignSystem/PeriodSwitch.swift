import SwiftUI

/// The Week / Fortnight / Month switch over the plan's figures, shared by every
/// screen that shows them.
struct PeriodSwitch: View {
    @Bindable private var periods = ViewPeriodStore.shared

    var body: some View {
        SegmentedInput(
            options: PlanPeriod.allCases.map { (value: $0, label: $0.label) },
            selection: $periods.period
        )
        .frame(maxWidth: 360)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Show amounts per")
        .accessibilityIdentifier("period-switch")
    }
}

/// The Pay cycle / Calendar month switch over actual spend.
struct SpendingRangeSwitch: View {
    @Binding var range: SpendingRange

    var body: some View {
        SegmentedInput(
            options: SpendingRange.allCases.map { (value: $0, label: $0.label) }, selection: $range
        )
        .frame(maxWidth: 360)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Show spending over")
        .accessibilityIdentifier("spending-range-switch")
    }
}
