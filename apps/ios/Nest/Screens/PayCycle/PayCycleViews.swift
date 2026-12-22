import SwiftUI

/// The copy for the household's pay cycle and the offer to switch it.
enum PayCyclePresentation {
    static let title = "Pay cycle"
    static let effects =
        "Sets the dates Spending runs over, the amounts on Pay splits and the period your plan opens on, for everyone in the household."
    static let changeLabel = "Change pay cycle"
    static let cancelPendingLabel = "Cancel this change"
    static let noPayday = "No payday set"
    static let paydayLabel = "Payday"
    static let paydayDescription =
        "A day you are paid on. The new cycle starts then, or today if that day has passed."
    static let saveError = "Your pay cycle couldn’t be changed. Please try again."

    /// `Next payday 7 Jan 2027`.
    static func nextPayday(_ day: String?) -> String {
        day.map { "Next payday \(InflowsPresentation.formatIsoDate($0))" } ?? noPayday
    }

    /// `Changes to monthly on 15 Jan 2027`; a change of payday alone says so.
    static func pending(_ change: HouseholdPayCycle, from current: PlanPeriod) -> String {
        let day = InflowsPresentation.formatIsoDate(change.validFrom)
        return change.cadence == current
            ? "Payday changes on \(day)" : "Changes to \(change.cadence.adjective) on \(day)"
    }

    /// `Starts on 15 Jan 2027`, or `Starts today` for a payday not still to come.
    static func starts(_ payday: String, today: String) -> String {
        payday > today ? "Starts on \(InflowsPresentation.formatIsoDate(payday))" : "Starts today"
    }

    static func offerTitle(_ offer: PayCycleSwitchOffer) -> String {
        "Switch to a \(offer.cadence.adjective) pay cycle?"
    }

    static func offerMessage(_ offer: PayCycleSwitchOffer) -> String {
        "\(offer.inflowName) is saved. It is paid \(offer.cadence.adjective), and your household’s pay cycle is \(offer.current.adjective). Switching changes the dates Spending runs over, the amounts on Pay splits and the period your plan opens on."
    }

    static func acceptLabel(_ offer: PayCycleSwitchOffer) -> String {
        "Switch to \(offer.cadence.adjective)"
    }

    static func declineLabel(_ offer: PayCycleSwitchOffer) -> String {
        "Stay \(offer.current.adjective)"
    }
}

/// Household's pay cycle: what is in force, the change to come, and changing it.
struct PayCycleCard: View {
    let store: PayCycleStore
    @State private var changing = false
    @State private var cancelling = false
    @State private var failed = false

    var body: some View {
        NestCard {
            VStack(alignment: .leading, spacing: NestSpacing.md) {
                Text(PayCyclePresentation.title)
                    .font(.system(size: 16, weight: .bold, design: .rounded))
                    .foregroundStyle(NestColor.text)
                    .accessibilityAddTraits(.isHeader)
                VStack(alignment: .leading, spacing: 2) {
                    Text(store.cycles.isEmpty ? " " : store.cadence.title)
                        .font(.system(size: 16, weight: .semibold)).foregroundStyle(NestColor.text)
                    Text(store.cycles.isEmpty ? " " : PayCyclePresentation.nextPayday(store.nextPayday))
                        .font(.system(size: 14)).foregroundStyle(NestColor.dimmedText)
                }
                .accessibilityElement(children: .combine)
                if let pending = store.pending {
                    VStack(alignment: .leading, spacing: NestSpacing.xs) {
                        NestPill(
                            text: PayCyclePresentation.pending(pending, from: store.cadence),
                            tone: .info)
                        Button(PayCyclePresentation.cancelPendingLabel, action: cancel)
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(NestColor.negative)
                            .buttonStyle(.plain)
                            .disabled(cancelling)
                    }
                }
                Text(PayCyclePresentation.effects)
                    .font(.system(size: 14)).foregroundStyle(NestColor.dimmedText)
                    .fixedSize(horizontal: false, vertical: true)
                Button(PayCyclePresentation.changeLabel) { changing = true }
                    .buttonStyle(HouseholdButtonStyle(kind: .light))
                    .disabled(store.cycles.isEmpty)
                    .accessibilityIdentifier("change-pay-cycle")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .task { await store.load() }
        .sheet(isPresented: $changing) { PayCycleSheet(store: store, offer: nil) }
        .alert("Couldn't cancel the change", isPresented: $failed) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(PayCyclePresentation.saveError)
        }
    }

    private func cancel() {
        cancelling = true
        Task {
            defer { cancelling = false }
            do { try await store.cancelPending() } catch { failed = true }
        }
    }
}

/// Changes the pay cycle: to the cadence `offer` names, or to any the member picks.
struct PayCycleSheet: View {
    let store: PayCycleStore
    let offer: PayCycleSwitchOffer?
    @Environment(\.dismiss) private var dismiss
    @State private var cadence: PlanPeriod
    @State private var payday: String?
    @State private var saving = false
    @State private var failed = false
    private let initial: (cadence: PlanPeriod, payday: String?)

    init(store: PayCycleStore, offer: PayCycleSwitchOffer?) {
        self.store = store
        self.offer = offer
        let payday = offer == nil ? store.nextPayday : offer?.firstPayday
        initial = (store.latestCadence, store.nextPayday)
        _cadence = State(initialValue: offer?.cadence ?? store.latestCadence)
        _payday = State(initialValue: payday)
    }

    private var canSave: Bool {
        payday != nil && (offer != nil || cadence != initial.cadence || payday != initial.payday)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: NestSpacing.md) {
            Text(offer.map(PayCyclePresentation.offerTitle) ?? PayCyclePresentation.changeLabel)
                .font(NestFont.heading).foregroundStyle(NestColor.text)
                .accessibilityAddTraits(.isHeader)
            Text(offer.map(PayCyclePresentation.offerMessage) ?? PayCyclePresentation.effects)
                .font(.system(size: 14)).foregroundStyle(NestColor.dimmedText)
                .fixedSize(horizontal: false, vertical: true)
            if offer == nil {
                SegmentedInput(
                    options: PlanPeriod.allCases.map { (value: $0, label: $0.title) },
                    selection: $cadence)
            }
            LabelledField(
                label: PayCyclePresentation.paydayLabel,
                description: PayCyclePresentation.paydayDescription
            ) { InflowDateInput(iso: $payday) }
            if canSave, let payday {
                Text(PayCyclePresentation.starts(payday, today: store.today))
                    .font(.system(size: 14, weight: .medium)).foregroundStyle(NestColor.text)
            }
            if failed { FormError(message: PayCyclePresentation.saveError) }
            FormFooter(
                submitLabel: offer.map(PayCyclePresentation.acceptLabel) ?? "Save",
                cancelLabel: offer.map(PayCyclePresentation.declineLabel) ?? "Cancel",
                canSubmit: canSave, submitting: saving, onSubmit: save, onCancel: { dismiss() })
            Spacer(minLength: 0)
        }
        .padding(NestSpacing.lg)
        .frame(minWidth: 320, maxWidth: .infinity, alignment: .leading)
        .background(NestColor.background)
        #if os(macOS)
            .frame(width: 440)
        #endif
        .presentationDetents([.medium, .large])
    }

    private func save() {
        saving = true
        failed = false
        Task {
            defer { saving = false }
            do {
                try await store.change(to: cadence, payday: payday)
                dismiss()
            } catch { failed = true }
        }
    }
}

extension View {
    /// Presents `offer`, once set, as its own decision after the inflow has saved.
    func payCycleOffer(_ offer: Binding<PayCycleSwitchOffer?>, store: PayCycleStore) -> some View {
        sheet(item: offer) { PayCycleSheet(store: store, offer: $0) }
    }
}
