import SwiftUI

private enum BreakdownFormOptions {
    /// Every group but Temporary: a breakdown's line has no end date.
    static let groups: [(value: BudgetGroup, label: String)] = BudgetGroup.allCases
        .filter { $0 != .temporary }.map { ($0, $0.title) }
}

/// Runs `submit` with the form's in-flight and error state, showing `failure` if it throws.
@MainActor
private func save(
    submitting: Binding<Bool>, error message: Binding<String?>, failure: String,
    _ submit: @escaping () async throws -> Void
) {
    guard !submitting.wrappedValue else { return }
    submitting.wrappedValue = true
    message.wrappedValue = nil
    Task {
        do {
            try await submit()
        } catch {
            message.wrappedValue = failure
        }
        submitting.wrappedValue = false
    }
}

/// The breakdown add form and edit form, mirroring the PWA's `NewBreakdownForm`:
/// a name and the group its rolled-up item belongs to.
struct BreakdownFormView: View {
    let onSubmit: (BreakdownInput) async throws -> Void
    let onCancel: () -> Void

    @State private var form: BreakdownFormState
    @State private var submitting = false
    @State private var error: String?

    init(
        form: BreakdownFormState, onSubmit: @escaping (BreakdownInput) async throws -> Void,
        onCancel: @escaping () -> Void
    ) {
        _form = State(initialValue: form)
        self.onSubmit = onSubmit
        self.onCancel = onCancel
    }

    private var isEditing: Bool { form.initial != nil }

    var body: some View {
        FormCard {
            TextInput(label: "Name", text: $form.name)
                .accessibilityIdentifier("breakdown-name")
            SelectInput(
                label: "Group", description: BreakdownCopy.groupDescription,
                options: BreakdownFormOptions.groups, selection: $form.group)
            if let error { FormError(message: error) }
            FormFooter(
                submitLabel: isEditing ? "Save changes" : "Add breakdown",
                canSubmit: form.canSubmit, submitting: submitting, onSubmit: submit,
                onCancel: onCancel)
        }
        .accessibilityIdentifier("breakdown-form")
    }

    private func submit() {
        guard let input = form.input else { return }
        save(
            submitting: $submitting, error: $error,
            failure: isEditing ? BreakdownCopy.saveFailed : BreakdownCopy.createFailed
        ) { try await onSubmit(input) }
    }
}

/// The breakdown's settings on its detail screen, mirroring the PWA's
/// `BreakdownSettings`: its name and group with Save changes, and Delete breakdown.
struct BreakdownSettingsView: View {
    let breakdown: Breakdown
    let onSave: (BreakdownInput) async throws -> Void
    let onDelete: () -> Void

    @State private var form: BreakdownFormState
    @State private var submitting = false
    @State private var error: String?

    init(
        breakdown: Breakdown, onSave: @escaping (BreakdownInput) async throws -> Void,
        onDelete: @escaping () -> Void
    ) {
        self.breakdown = breakdown
        self.onSave = onSave
        self.onDelete = onDelete
        _form = State(initialValue: BreakdownFormState(initial: breakdown))
    }

    var body: some View {
        FormCard {
            TextInput(label: "Name", text: $form.name)
                .accessibilityIdentifier("breakdown-settings-name")
            SelectInput(
                label: "Group", options: BreakdownFormOptions.groups, selection: $form.group)
            if let error { FormError(message: error) }
            HStack(spacing: FormMetric.xs) {
                Button(submitting ? "Saving…" : "Save changes", action: submit)
                    .buttonStyle(FormButtonStyle(kind: .primary))
                    .disabled(!form.canSubmit || submitting)
                Button("Delete breakdown", role: .destructive, action: onDelete)
                    .buttonStyle(FormButtonStyle(kind: .secondary))
                    .foregroundStyle(NestColor.negative)
            }
        }
        .accessibilityIdentifier("breakdown-settings")
    }

    private func submit() {
        guard let input = form.input else { return }
        save(submitting: $submitting, error: $error, failure: BreakdownCopy.saveFailed) {
            try await onSave(input)
            form = BreakdownFormState(
                initial: Breakdown(
                    createdAt: breakdown.createdAt, householdId: breakdown.householdId,
                    id: breakdown.id, kind: breakdown.kind, lineGroup: input.lineGroup,
                    name: input.name, updatedAt: breakdown.updatedAt))
        }
    }
}

/// The breakdown item add/edit form, mirroring the PWA's `BreakdownItemForm`
/// field for field: name, frequency (with its interval), amount.
struct BreakdownItemFormView: View {
    let onSubmit: (BreakdownItemInput) async throws -> Void
    let onCancel: () -> Void

    @State private var form: BreakdownItemFormState
    @State private var submitting = false
    @State private var error: String?

    init(
        form: BreakdownItemFormState,
        onSubmit: @escaping (BreakdownItemInput) async throws -> Void,
        onCancel: @escaping () -> Void
    ) {
        _form = State(initialValue: form)
        self.onSubmit = onSubmit
        self.onCancel = onCancel
    }

    var body: some View {
        FormCard {
            TextInput(label: "Name", text: $form.name)
                .accessibilityIdentifier("breakdown-item-name")
            FrequencyInput(
                description: BreakdownCopy.frequencyDescription,
                frequency: $form.frequency, interval: $form.interval,
                intervalLabel: { "\($0 == .everyNMonths ? "Months" : "Weeks") between allocations" },
                intervalDescription: {
                    let unit = $0 == .everyNMonths ? "months" : "weeks"
                    return
                        "How many \(unit) apart each allocation lands (e.g. 4 for once every four \(unit))."
                })
            TextInput(label: "Amount", prefix: "$", decimal: true, text: $form.amount)
                .accessibilityIdentifier("breakdown-item-amount")
            if let error { FormError(message: error) }
            FormFooter(
                submitLabel: form.isEditing ? "Save changes" : "Add item",
                canSubmit: form.canSubmit, submitting: submitting, onSubmit: submit,
                onCancel: onCancel)
        }
        .accessibilityIdentifier("breakdown-item-form")
    }

    private func submit() {
        guard let input = form.input else { return }
        save(submitting: $submitting, error: $error, failure: BreakdownCopy.itemSaveFailed) {
            try await onSubmit(input)
        }
    }
}
