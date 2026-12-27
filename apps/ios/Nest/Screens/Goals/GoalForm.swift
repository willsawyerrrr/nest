import SwiftUI

/// A labelled Mantine `sm` field: 14pt medium label, optional dimmed description
/// and a 36pt bordered control.
private struct GoalField<Control: View>: View {
    let label: String
    var description: String?
    @ViewBuilder var control: Control

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.system(size: 14, weight: .medium)).foregroundStyle(NestColor.text)
            if let description {
                Text(description).font(.system(size: 12)).foregroundStyle(NestColor.dimmedText)
            }
            control
                .font(.system(size: 14))
                .foregroundStyle(NestColor.text)
                .padding(.horizontal, NestSpacing.sm)
                .frame(minHeight: 36, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    NestColor.surface,
                    in: RoundedRectangle(cornerRadius: NestRadius.md, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: NestRadius.md, style: .continuous)
                        .strokeBorder(NestColor.border, lineWidth: 1))
        }
    }
}

/// A dollars text field with its symbol.
private struct GoalMoneyField: View {
    @Binding var text: String

    var body: some View {
        HStack(spacing: 2) {
            Text("$").foregroundStyle(NestColor.dimmedText)
            TextField("", text: $text).textFieldStyle(.plain)
                #if os(iOS)
                    .keyboardType(.decimalPad)
                #endif
        }
    }
}

/// The fields only Nest's projections read, on every goal's form.
private struct GoalSettingsFields: View {
    @Binding var draft: GoalDraft
    /// Whether the goal is saved in instalments, whose own dates the interest never moves.
    var inInstalments = false

    var body: some View {
        GoalField(
            label: "Modelled interest rate (% p.a.)",
            description: inInstalments
                ? "Optional. Counts the interest this money earns in your tax estimate."
                : "Optional. Compounds fortnightly in the projected ETA and required contribution."
        ) {
            HStack(spacing: 2) {
                TextField("", text: $draft.interestRate).textFieldStyle(.plain)
                    #if os(iOS)
                        .keyboardType(.decimalPad)
                    #endif
                Text("%").foregroundStyle(NestColor.dimmedText)
            }
        }
        if !inInstalments {
            GoalField(
                label: "Planned fortnightly contribution",
                description:
                    "Optional. What this goal draws from freed-up saving once the goals above it finish. Blank draws the whole available amount."
            ) { GoalMoneyField(text: $draft.plannedContribution) }
        }
    }
}

/// The form for a goal Up manages: what Up set, read-only, above the planning
/// settings Nest keeps.
struct ManagedGoalForm: View {
    let goal: SavingsGoal
    let row: GoalRow
    let onSubmit: (GoalSettings) async throws -> Void
    let onCancel: () -> Void

    @State private var draft: GoalDraft
    @State private var submitting = false
    @State private var error: String?

    init(
        goal: SavingsGoal, row: GoalRow,
        onSubmit: @escaping (GoalSettings) async throws -> Void, onCancel: @escaping () -> Void
    ) {
        self.goal = goal
        self.row = row
        self.onSubmit = onSubmit
        self.onCancel = onCancel
        _draft = State(initialValue: GoalDraft(goal: goal))
    }

    var body: some View {
        NestCard(padding: NestSpacing.sm) {
            VStack(alignment: .leading, spacing: NestSpacing.xs) {
                heading(
                    GoalsPresentation.managedLabel,
                    note: goal.isMaybuy
                        ? GoalsPresentation.maybuyManagedNote : GoalsPresentation.managedNote)
                ForEach(GoalsPresentation.managedDetails(goal, row: row), id: \.label) {
                    detail($0.label, $0.value)
                }
                OpenUpLink()
                Divider().padding(.vertical, NestSpacing.xs)
                heading(
                    "Nest planning settings",
                    note: goal.isMaybuy
                        ? GoalsPresentation.maybuySettingsNote : GoalsPresentation.settingsNote)
                GoalSettingsFields(draft: $draft, inInstalments: goal.isMaybuy)
                if let error {
                    Text(error).font(.system(size: 14)).foregroundStyle(NestColor.negative)
                        .accessibilityAddTraits(.isStaticText)
                }
                HStack(spacing: NestSpacing.xs) {
                    Button(submitting ? "Saving…" : "Save settings") { Task { await submit() } }
                        .buttonStyle(GoalPrimaryButtonStyle())
                        .disabled(submitting)
                    Button("Cancel", action: onCancel)
                        .buttonStyle(GoalPrimaryButtonStyle(primary: false))
                }
            }
        }
    }

    private func heading(_ title: String, note: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.system(size: 14, weight: .semibold)).foregroundStyle(NestColor.text)
                .accessibilityAddTraits(.isHeader)
            Text(note).font(.system(size: 12)).foregroundStyle(NestColor.dimmedText)
        }
    }

    private func detail(_ label: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(NestColor.dimmedText)
            Spacer()
            Text(value).foregroundStyle(NestColor.text).monospacedDigit()
        }
        .font(.system(size: 14))
        .accessibilityElement(children: .combine)
    }

    private func submit() async {
        submitting = true
        error = nil
        do {
            try await onSubmit(draft.settings)
        } catch {
            self.error = GoalDraft.saveFailure
        }
        submitting = false
    }
}

/// The add and edit form for one savings goal, in the PWA's bordered form card.
struct GoalForm: View {
    let editing: SavingsGoal?
    let savers: [GoalSaver]
    let onSubmit: (GoalInput) async throws -> Void
    let onCancel: () -> Void

    @State private var draft: GoalDraft
    @State private var submitting = false
    @State private var error: String?

    init(
        editing: SavingsGoal?, savers: [GoalSaver], promoted: PromoteDraft? = nil,
        onSubmit: @escaping (GoalInput) async throws -> Void, onCancel: @escaping () -> Void
    ) {
        self.editing = editing
        self.savers = savers
        self.onSubmit = onSubmit
        self.onCancel = onCancel
        _draft = State(
            initialValue: editing.map(GoalDraft.init(goal:)) ?? promoted.map(GoalDraft.init(promoted:))
                ?? GoalDraft())
    }

    private var submitLabel: String {
        submitting ? "Saving…" : editing == nil ? "Add goal" : "Save changes"
    }

    var body: some View {
        NestCard(padding: NestSpacing.sm) {
            VStack(alignment: .leading, spacing: NestSpacing.xs) {
                GoalField(label: "Name") {
                    TextField("", text: $draft.name).textFieldStyle(.plain)
                }
                GoalField(label: "Target amount") { GoalMoneyField(text: $draft.targetAmount) }
                GoalField(
                    label: "Target date",
                    description: "Optional. Sets the contribution needed to reach the target."
                ) { dateControl }
                GoalSettingsFields(draft: $draft)
                saverControl
                if draft.linkedSaverDeleted(in: savers) {
                    GoalAlert(
                        text:
                            "This saver was deleted at its source. Link the goal to a current saver, or clear the link and track the balance manually.",
                        tone: .warning, compact: true)
                }
                if draft.linkedAccountID == nil {
                    GoalField(label: "Current balance", description: "Entered manually for now.") {
                        GoalMoneyField(text: $draft.currentBalance)
                    }
                }
                if let error {
                    Text(error).font(.system(size: 14)).foregroundStyle(NestColor.negative)
                        .accessibilityAddTraits(.isStaticText)
                }
                HStack(spacing: NestSpacing.xs) {
                    Button(submitLabel) { Task { await submit() } }
                        .buttonStyle(GoalPrimaryButtonStyle())
                        .disabled(!draft.canSubmit || submitting)
                    Button("Cancel", action: onCancel)
                        .buttonStyle(GoalPrimaryButtonStyle(primary: false))
                }
            }
        }
    }

    private var dateControl: some View {
        HStack {
            if let iso = draft.targetDate {
                DatePicker(
                    "Target date", selection: dateBinding(iso), displayedComponents: .date
                )
                .labelsHidden()
                .environment(\.locale, Locale(identifier: "en_AU"))
                Spacer()
                Button {
                    draft.targetDate = nil
                } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(NestColor.dimmedText)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear target date")
            } else {
                Button("Set a date") { draft.targetDate = Self.iso(Date()) }
                    .buttonStyle(.plain).foregroundStyle(NestColor.dimmedText)
                Spacer()
            }
        }
    }

    private var saverControl: some View {
        Group {
            if savers.isEmpty {
                Text("Connect a bank and sync to link a saver.")
                    .font(.system(size: 12)).foregroundStyle(NestColor.dimmedText)
            } else {
                GoalField(
                    label: "Synced saver",
                    description: "Optional. Pulls the current balance from a synced saver."
                ) {
                    Menu {
                        Button("Not linked") { draft.link(nil) }
                        ForEach(savers) { saver in
                            Button(
                                saver.isDeletedAtSource
                                    ? "\(saver.name) (deleted at source)" : saver.name
                            ) { draft.link(saver) }
                        }
                    } label: {
                        HStack {
                            Text(selectedSaverName ?? "Not linked")
                                .foregroundStyle(
                                    selectedSaverName == nil ? NestColor.dimmedText : NestColor.text)
                            Spacer()
                            Image(systemName: "chevron.up.chevron.down").font(.system(size: 10))
                                .foregroundStyle(NestColor.dimmedText)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private var selectedSaverName: String? {
        savers.first { $0.id == draft.linkedAccountID }.map {
            $0.isDeletedAtSource ? "\($0.name) (deleted at source)" : $0.name
        }
    }

    private func submit() async {
        guard draft.canSubmit else { return }
        submitting = true
        error = nil
        do {
            try await onSubmit(draft.input(queuePosition: editing?.queuePosition))
        } catch {
            self.error = GoalDraft.saveFailure
        }
        submitting = false
    }

    private func dateBinding(_ iso: String) -> Binding<Date> {
        Binding(
            get: { Self.date(iso) ?? Date() },
            set: { draft.targetDate = Self.iso($0) })
    }

    private static func date(_ iso: String) -> Date? {
        let parts = iso.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return Calendar(identifier: .gregorian).date(
            from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    private static func iso(_ date: Date) -> String {
        let parts = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 1, parts.day ?? 1)
    }
}
