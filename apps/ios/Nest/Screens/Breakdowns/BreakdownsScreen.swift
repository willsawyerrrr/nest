import SwiftUI

/// The native Breakdowns route: the household's breakdowns with their rolled-up
/// totals, each pushing its detail. Both levels read and write through one view model.
struct BreakdownsScreen: View {
    @State private var model: BreakdownsViewModel
    private let periods = ViewPeriodStore.shared

    init(model: BreakdownsViewModel = BreakdownsViewModel()) {
        _model = State(initialValue: model)
    }

    var body: some View {
        ScreenStateView(state: model.state, retry: { Task { await model.retry() } }) { content in
            BreakdownsListView(
                model: model,
                presentation: BreakdownsPresentation(content: content, period: periods.period))
        }
        .task { await model.load() }
    }
}

/// A breakdown's id, the value pushed to open its detail.
private struct BreakdownID: Hashable {
    let id: String
}

/// Which list form is open: the add form, or one breakdown's edit form.
private enum BreakdownListEditing: Equatable {
    case add
    case breakdown(String)
}

struct BreakdownsListView: View {
    let model: BreakdownsViewModel
    let presentation: BreakdownsPresentation

    @State private var editing: BreakdownListEditing?
    @State private var deleting: BreakdownRow?
    @State private var deleteFailed = false

    var body: some View {
        NestPageSection(
            title: "Breakdowns",
            intro: "A breakdown is an itemised list whose items roll up into a single budget item."
        ) {
            if editing == .add {
                BreakdownFormView(
                    form: BreakdownFormState(),
                    onSubmit: { input in
                        try await model.createBreakdown(input)
                        editing = nil
                    },
                    onCancel: { editing = nil })
            } else {
                AddButton(label: "Add breakdown") { editing = .add }
                    .accessibilityIdentifier("add-breakdown")
            }
            if deleteFailed { FormError(message: BreakdownCopy.deleteFailed) }
            if !presentation.rows.isEmpty { PeriodSwitch() }
            if presentation.rows.isEmpty && editing != .add {
                NestEmptyState(text: "No breakdowns yet.")
            } else {
                VStack(spacing: NestSpacing.sm) {
                    ForEach(presentation.rows) { row in
                        if editing == .breakdown(row.id),
                            let breakdown = presentation.breakdown(id: row.id)
                        {
                            BreakdownFormView(
                                form: BreakdownFormState(initial: breakdown),
                                onSubmit: { input in
                                    try await model.updateBreakdown(id: row.id, input)
                                    editing = nil
                                },
                                onCancel: { editing = nil })
                        } else {
                            HStack(spacing: NestSpacing.xs) {
                                NavigationLink(value: BreakdownID(id: row.id)) {
                                    BreakdownCard(row: row)
                                }
                                .buttonStyle(.plain)
                                EditDeleteActions(
                                    onEdit: { editing = .breakdown(row.id) },
                                    onDelete: { deleting = row },
                                    editLabel: "Edit \(row.name)")
                            }
                        }
                    }
                }
            }
        }
        .navigationDestination(for: BreakdownID.self) { target in
            BreakdownDetailView(model: model, detail: presentation.detail(id: target.id))
        }
        .breakdownDeleteAlert($deleting) { row in
            deleteFailed = false
            do {
                try await model.deleteBreakdown(id: row.id)
            } catch {
                deleteFailed = true
            }
        }
    }
}

extension View {
    /// The PWA's "Delete breakdown?" confirmation for `target`, deleting with `delete`.
    fileprivate func breakdownDeleteAlert(
        _ target: Binding<BreakdownRow?>, delete: @escaping (BreakdownRow) async -> Void
    ) -> some View {
        alert(
            "Delete breakdown?",
            isPresented: Binding(
                get: { target.wrappedValue != nil }, set: { if !$0 { target.wrappedValue = nil } }),
            presenting: target.wrappedValue
        ) { row in
            Button("Delete", role: .destructive) { Task { await delete(row) } }
            Button("Cancel", role: .cancel) {}
        } message: { row in
            Text("Delete \(row.name)? \(BreakdownCopy.deleteBreakdownDescription)")
        }
    }
}

private struct BreakdownCard: View {
    let row: BreakdownRow

    var body: some View {
        NestCard {
            HStack(spacing: NestSpacing.sm) {
                VStack(alignment: .leading, spacing: NestSpacing.xxs) {
                    Text(row.name).font(NestFont.body).fontWeight(.semibold)
                        .foregroundStyle(NestColor.text)
                    HStack(spacing: NestSpacing.xs) {
                        Circle().fill(row.color.color).frame(width: 8, height: 8)
                        NestPill(text: row.groupLabel)
                    }
                }
                Spacer(minLength: 0)
                VStack(alignment: .trailing, spacing: NestSpacing.xxs) {
                    MoneyText(cents: Int(row.periodCents), colouring: false)
                        .accessibilityLabel(
                            "\(MoneyFormat.cents(Int(row.periodCents))) a \(row.period.noun)")
                        .font(NestFont.body).fontWeight(.semibold)
                    Text(MoneyFormat.perYear(Int(row.annualCents)))
                        .font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
                }
                Image(systemName: "chevron.right").foregroundStyle(NestColor.dimmedText)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Which detail form is open: the add form, or one item's edit form.
private enum BreakdownItemEditing: Equatable {
    case add
    case item(String)
}

/// One breakdown: its items and the period and annual totals they roll up to,
/// with the PWA's Edit toggle over the breakdown's settings and each item's edit
/// and delete controls.
struct BreakdownDetailView: View {
    let model: BreakdownsViewModel
    let detail: BreakdownDetail?

    @Environment(\.dismiss) private var dismiss
    @State private var showsSettings = false
    @State private var editing: BreakdownItemEditing?
    @State private var deletingItem: BreakdownItemRow?
    @State private var deletingBreakdown = false
    @State private var deleteFailed = false
    /// Set while the breakdown's delete runs, so the emptied detail shows nothing
    /// as the screen pops rather than "Breakdown not found".
    @State private var deleted = false

    var body: some View {
        if let detail {
            NestPageSection(title: detail.row.name) {
                VStack(alignment: .leading, spacing: NestSpacing.sm) {
                    if showsSettings {
                        BreakdownSettingsView(
                            breakdown: detail.breakdown,
                            onSave: { try await model.updateBreakdown(id: detail.row.id, $0) },
                            onDelete: { deletingBreakdown = true })
                    }
                    if deleteFailed { FormError(message: BreakdownCopy.deleteFailed) }
                    PeriodSwitch()
                    NestSectionHeader(title: "Items") {
                        Text(MoneyFormat.per(detail.row.period, Int(detail.row.periodCents)))
                            .fontWeight(.bold).monospacedDigit()
                            .foregroundStyle(NestColor.text)
                            .accessibilityLabel("Breakdown \(detail.row.period.adjective) total")
                    }
                    Text("Rolls up to \(MoneyFormat.perYear(Int(detail.row.annualCents))).")
                        .font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
                    if detail.items.isEmpty && editing != .add {
                        NestEmptyState(text: "No items yet.")
                    }
                    ForEach(detail.items) { item in
                        if editing == .item(item.id), let initial = detail.item(id: item.id) {
                            BreakdownItemFormView(
                                form: BreakdownItemFormState(initial: initial),
                                onSubmit: { input in
                                    try await model.updateItem(id: item.id, input)
                                    editing = nil
                                },
                                onCancel: { editing = nil })
                        } else {
                            HStack(spacing: NestSpacing.xs) {
                                ItemCard(item: item)
                                EditDeleteActions(
                                    onEdit: { editing = .item(item.id) },
                                    onDelete: { deletingItem = item },
                                    editLabel: "Edit \(item.name)")
                            }
                        }
                    }
                    if editing == .add {
                        BreakdownItemFormView(
                            form: BreakdownItemFormState(),
                            onSubmit: { input in
                                try await model.createItem(breakdownID: detail.row.id, input)
                                editing = nil
                            },
                            onCancel: { editing = nil })
                    } else {
                        AddButton(label: "Add item") { editing = .add }
                            .accessibilityIdentifier("add-breakdown-item")
                    }
                }
            }
            .navigationTitle(detail.row.name)
            #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button(showsSettings ? "Done" : "Edit") { showsSettings.toggle() }
                        .buttonStyle(.automatic)
                        .accessibilityIdentifier("breakdown-edit-toggle")
                }
            }
            .alert(
                "Delete item?",
                isPresented: Binding(
                    get: { deletingItem != nil }, set: { if !$0 { deletingItem = nil } }),
                presenting: deletingItem
            ) { item in
                Button("Delete", role: .destructive) {
                    Task { await run { try await model.deleteItem(id: item.id) } }
                }
                Button("Cancel", role: .cancel) {}
            } message: { item in
                Text("Delete \(item.name)? This cannot be undone.")
            }
            .alert("Delete breakdown?", isPresented: $deletingBreakdown) {
                Button("Delete", role: .destructive) {
                    deleted = true
                    Task {
                        if await run({ try await model.deleteBreakdown(id: detail.row.id) }) {
                            dismiss()
                        } else {
                            deleted = false
                        }
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Delete \(detail.row.name)? \(BreakdownCopy.deleteBreakdownDescription)")
            }
        } else if deleted {
            Color.clear
        } else {
            ErrorView(
                title: "Breakdown not found",
                message: NestError(.notFound).userMessage)
        }
    }

    /// Runs a delete, showing the failure line if it throws; whether it succeeded.
    @discardableResult
    private func run(_ delete: () async throws -> Void) async -> Bool {
        deleteFailed = false
        do {
            try await delete()
            return true
        } catch {
            deleteFailed = true
            return false
        }
    }
}

private struct ItemCard: View {
    let item: BreakdownItemRow

    var body: some View {
        NestCard {
            HStack(spacing: NestSpacing.sm) {
                VStack(alignment: .leading, spacing: NestSpacing.xxs) {
                    Text(item.name).font(NestFont.body).fontWeight(.semibold)
                        .foregroundStyle(NestColor.text)
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: NestSpacing.xs) { enteredAmount }
                        VStack(alignment: .leading, spacing: NestSpacing.xxs) { enteredAmount }
                    }
                }
                Spacer(minLength: NestSpacing.sm)
                NestPeriodAmount(cents: Int(item.periodCents), period: item.period)
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var enteredAmount: some View {
        MoneyText(cents: item.amountCents, colouring: false)
            .font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
        NestPill(text: item.frequencyLabel).fixedSize()
    }
}
