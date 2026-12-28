import SwiftUI

/// The native Goals route: savings goals with progress and projection, the
/// drag-reorderable Upcoming queue, the collapsed Reached section, and add, edit and delete. A `draft` (a wishlist
/// item promoted to a goal) opens a prefilled add form above the list.
struct GoalsScreen: View {
    @State private var model: GoalsViewModel
    @State private var draft: PromoteDraft?
    private let planning = PlanningStore.shared

    init(model: GoalsViewModel = GoalsViewModel(), draft: PromoteDraft? = nil) {
        _model = State(initialValue: model)
        _draft = State(initialValue: draft)
    }

    var body: some View {
        ScreenStateView(state: model.state, retry: { Task { await model.retry() } }) { content in
            GoalsContentView(model: model, content: content, draft: $draft)
        }
        .task(id: planning.revision) { await model.load() }
    }
}

/// What the inline form is doing.
private enum GoalEditing: Equatable {
    case none
    case adding
    case editing(String)
    /// Adding a budget item that funds the goal.
    case funding(String)
}

struct GoalsContentView: View {
    let model: GoalsViewModel
    let content: GoalsContent
    @Binding var draft: PromoteDraft?

    @State private var editing = GoalEditing.none
    @State private var deleting: GoalRow?
    @State private var showsReached = false
    @State private var width: CGFloat = 0
    @State private var queueFrames: [String: CGRect] = [:]
    @GestureState private var drag: QueueDrag?

    private static let queueSpace = "goal-queue"

    private var presentation: GoalsPresentation { GoalsPresentation(content: content) }
    private var savers: [GoalSaver] { content.rows.saverList }
    private var isWide: Bool { width >= 768 }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: NestSpacing.md) {
                PlanningBanner()
                refreshRow
                if let error = model.syncError { GoalAlert(text: error) }
                if let draft { promoted(draft) }
                activeList
                if !presentation.queued.isEmpty { upcoming }
                if !presentation.reached.isEmpty { reached }
            }
            .padding(NestSpacing.md)
            .background(
                GeometryReader { Color.clear.preference(key: GoalsWidthKey.self, value: $0.size.width) })
        }
        .onPreferenceChange(GoalsWidthKey.self) { width = $0 }
        .refreshable { await model.syncFromUp() }
        .alert(
            "Delete goal?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            presenting: deleting
        ) { goal in
            Button("Delete", role: .destructive) {
                Task { try? await model.remove(id: goal.id) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { goal in
            Text("Delete \(goal.name)? This cannot be undone.")
        }
    }

    private var refreshRow: some View {
        HStack {
            Spacer()
            Button {
                Task { await model.syncFromUp() }
            } label: {
                HStack(spacing: 6) {
                    if model.isSyncing {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "arrow.clockwise").font(.system(size: 12, weight: .semibold))
                    }
                    Text("Refresh").font(.system(size: 12, weight: .semibold))
                }
                .foregroundStyle(NestColor.brand)
                .padding(.horizontal, NestSpacing.sm)
                .frame(height: 30)
                .background(
                    NestColor.brand.opacity(0.16),
                    in: RoundedRectangle(cornerRadius: NestRadius.md, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(model.isSyncing)
        }
    }

    private var activeList: some View {
        VStack(alignment: .leading, spacing: NestSpacing.md) {
            if presentation.active.isEmpty && editing != .adding {
                Text(GoalsPresentation.emptyMessage)
                    .font(.system(size: 14)).foregroundStyle(NestColor.dimmedText)
            }
            ForEach(presentation.active) { goal in
                item(goal, reorderable: false)
            }
            if editing == .adding {
                form(editing: nil)
            } else {
                GoalAddButton(label: "Add goal") { editing = .adding }
            }
        }
    }

    private var upcoming: some View {
        VStack(alignment: .leading, spacing: NestSpacing.xs) {
            Text("Upcoming")
                .font(.system(size: 16, weight: .semibold, design: .rounded))
                .foregroundStyle(NestColor.text)
            Text(GoalsPresentation.upcomingNote)
                .font(.system(size: 12)).foregroundStyle(NestColor.dimmedText)
            if let error = model.reorderError { GoalAlert(text: error) }
            ForEach(presentation.queued) { goal in
                item(goal, reorderable: presentation.queued.count > 1)
            }
        }
        .coordinateSpace(.named(Self.queueSpace))
    }

    private var reached: some View {
        VStack(alignment: .leading, spacing: NestSpacing.xs) {
            Button {
                showsReached.toggle()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: showsReached ? "chevron.down" : "chevron.right")
                        .font(.system(size: 14, weight: .semibold))
                        .frame(width: 18)
                    Text("Reached (\(presentation.reached.count))")
                        .font(.system(size: 16, weight: .semibold, design: .rounded))
                }
                .foregroundStyle(NestColor.text)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isHeader)
            .accessibilityValue(showsReached ? "Expanded" : "Collapsed")
            if showsReached {
                Text(GoalsPresentation.reachedNote)
                    .font(.system(size: 12)).foregroundStyle(NestColor.dimmedText)
                ForEach(presentation.reached) { goal in
                    item(goal, reorderable: false)
                }
            }
        }
    }

    @ViewBuilder
    private func item(_ goal: GoalRow, reorderable: Bool) -> some View {
        if editing == .editing(goal.id),
            let stored = content.rows.savingsGoals.first(where: { $0.id == goal.id })
        {
            if stored.isManagedInUp {
                managed(stored, row: goal)
            } else {
                form(editing: stored)
            }
        } else {
            if reorderable { queuedItem(goal) } else { display(goal, handle: nil) }
            if editing == .funding(goal.id),
                let stored = content.rows.savingsGoals.first(where: { $0.id == goal.id })
            {
                GoalBudgetLineForm(
                    goal: stored,
                    onSaved: {
                        editing = .none
                        await model.load()
                    },
                    onCancel: { editing = .none })
            }
        }
    }

    private func form(editing stored: SavingsGoal?) -> some View {
        GoalForm(
            editing: stored, savers: savers,
            onSubmit: { input in
                if let stored {
                    try await model.update(id: stored.id, input: input)
                } else {
                    try await model.create(input)
                }
                editing = .none
            },
            onCancel: { editing = .none })
    }

    private func managed(_ stored: SavingsGoal, row: GoalRow) -> some View {
        ManagedGoalForm(
            goal: stored, row: row,
            onSubmit: { settings in
                try await model.update(id: stored.id, settings: settings)
                editing = .none
            },
            onCancel: { editing = .none })
    }

    private func promoted(_ draft: PromoteDraft) -> some View {
        VStack(alignment: .leading, spacing: NestSpacing.xs) {
            Text(
                "New goal from your wishlist item “\(draft.name)”. Adjust and save it, or cancel to leave the wishlist item as it is."
            )
            .font(.system(size: 14)).foregroundStyle(NestColor.dimmedText)
            GoalForm(
                editing: nil, savers: savers, promoted: draft,
                onSubmit: { input in
                    try await model.create(input)
                    self.draft = nil
                },
                onCancel: { self.draft = nil })
        }
    }

    private func display(_ goal: GoalRow, handle: AnyView?) -> some View {
        Group {
            if isWide {
                GoalListRow(
                    goal: goal, handle: handle, onAddLine: { editing = .funding(goal.id) },
                    onEdit: { editing = .editing(goal.id) }, onDelete: { deleting = goal })
            } else {
                GoalCard(
                    goal: goal, handle: handle, onAddLine: { editing = .funding(goal.id) },
                    onEdit: { editing = .editing(goal.id) }, onDelete: { deleting = goal })
            }
        }
    }

    private func queuedItem(_ goal: GoalRow) -> some View {
        let isDragged = drag?.id == goal.id
        return display(goal, handle: AnyView(reorderControls(goal)))
            .background(isDragged ? NestColor.surface : .clear)
            .overlay {
                if let drag, !isDragged, dropTarget(at: drag.y) == goal.id {
                    RoundedRectangle(cornerRadius: NestRadius.md, style: .continuous)
                        .strokeBorder(NestColor.brand, style: StrokeStyle(lineWidth: 2, dash: [5, 4]))
                        .allowsHitTesting(false)
                }
            }
            .opacity(isDragged ? 0.8 : 1)
            .offset(y: isDragged ? drag?.translation ?? 0 : 0)
            .zIndex(isDragged ? 1 : 0)
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .named(Self.queueSpace))
            } action: {
                queueFrames[goal.id] = $0
            }
            .accessibilityAction(named: "Move up") { move(goal, by: -1) }
            .accessibilityAction(named: "Move down") { move(goal, by: 1) }
    }

    /// The grip that drags a queued goal, and the menu that moves it a place at a time.
    private func reorderControls(_ goal: GoalRow) -> some View {
        let ids = presentation.queued.map(\.id)
        return HStack(spacing: 4) {
            Image(systemName: "line.3.horizontal")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(NestColor.dimmedText)
                .frame(width: 32, height: 32)
                .contentShape(Rectangle())
                .highPriorityGesture(
                    DragGesture(minimumDistance: 0, coordinateSpace: .named(Self.queueSpace))
                        .updating($drag) { value, drag, _ in
                            drag = QueueDrag(
                                id: goal.id, y: value.location.y, translation: value.translation.height)
                        }
                        .onEnded { value in
                            if let target = dropTarget(at: value.location.y) { move(goal, over: target) }
                        }
                )
                .accessibilityElement()
                .accessibilityLabel("Reorder \(goal.name)")
            Menu {
                Button("Move up", systemImage: "arrow.up") { move(goal, by: -1) }
                    .disabled(goal.id == ids.first)
                Button("Move down", systemImage: "arrow.down") { move(goal, by: 1) }
                    .disabled(goal.id == ids.last)
            } label: {
                Image(systemName: "arrow.up.arrow.down")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(NestColor.brand)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .menuIndicator(.hidden)
            .buttonStyle(.plain)
            .fixedSize()
            .accessibilityLabel("Move \(goal.name)")
        }
    }

    private func dropTarget(at y: CGFloat) -> String? {
        GoalsPresentation.dropTarget(at: y, ids: presentation.queued.map(\.id), frames: queueFrames)
    }

    private func move(_ goal: GoalRow, by step: Int) {
        let ids = presentation.queued.map(\.id)
        guard let index = ids.firstIndex(of: goal.id), ids.indices.contains(index + step) else { return }
        move(goal, over: ids[index + step])
    }

    private func move(_ goal: GoalRow, over target: String) {
        guard let order = presentation.reordered(dragging: goal.id, over: target) else { return }
        Task { await model.reorder(order) }
    }
}

/// A queued goal under the pointer, in the queue's coordinate space.
private struct QueueDrag {
    let id: String
    let y: CGFloat
    let translation: CGFloat
}

/// One goal as a compact bordered card, for narrow widths.
struct GoalCard: View {
    let goal: GoalRow
    let handle: AnyView?
    let onAddLine: () -> Void
    let onEdit: () -> Void
    let onDelete: () -> Void

    var body: some View {
        NestCard(padding: NestSpacing.sm) {
            VStack(alignment: .leading, spacing: NestSpacing.xs) {
                HStack(alignment: .center, spacing: NestSpacing.sm) {
                    Text(goal.name)
                        .font(.system(size: 14, weight: .semibold)).foregroundStyle(NestColor.text)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    HStack(spacing: 4) {
                        GoalBadge(text: goal.status.label, tone: goal.status.tone)
                        if let handle { handle }
                        GoalEditDeleteActions(
                            isManagedInUp: goal.isManagedInUp, onEdit: onEdit, onDelete: onDelete)
                    }
                }
                HStack(alignment: .firstTextBaseline) {
                    Text("\(MoneyFormat.cents(goal.balanceCents)) of \(MoneyFormat.cents(goal.targetCents))")
                        .font(.system(size: 12)).foregroundStyle(NestColor.dimmedText).monospacedDigit()
                    Spacer()
                    Text("\(goal.roundedPercent)%")
                        .font(.system(size: 12, weight: .semibold)).foregroundStyle(NestColor.text)
                }
                GoalProgressBar(percent: goal.percent, tone: goal.status.tone, name: goal.name)
                GoalSegmentsText(segments: goal.eta)
                if let saver = goal.saverName {
                    HStack(spacing: NestSpacing.xs) {
                        Text("From synced saver \(saver)")
                            .font(.system(size: 12)).foregroundStyle(NestColor.dimmedText)
                        if goal.saverDeleted { GoalBadge(text: "Deleted at source", tone: .warning) }
                        if goal.isManagedInUp { GoalBadge(text: GoalsPresentation.managedLabel) }
                    }
                }
                if goal.saverDeleted {
                    Text("This saver was deleted at its source. Relink the goal to a current saver.")
                        .font(.system(size: 12)).foregroundStyle(NestColor.dimmedText)
                }
                if goal.contributionCents > 0 {
                    Text("Linked contribution \(MoneyFormat.perFortnight(goal.contributionCents))")
                        .font(.system(size: 12)).foregroundStyle(NestColor.dimmedText)
                }
                if !goal.isMaybuy {
                    Button(action: onAddLine) {
                        Label(GoalsPresentation.addLineLabel, systemImage: "plus")
                            .font(.system(size: 12, weight: .semibold)).foregroundStyle(NestColor.brand)
                            .frame(minHeight: 28).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .accessibilityElement(children: .contain)
    }
}

/// One goal as a dense table-like row, for wide layouts.
struct GoalListRow: View {
    let goal: GoalRow
    let handle: AnyView?
    let onAddLine: () -> Void
    let onEdit: () -> Void
    let onDelete: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: NestSpacing.md) {
                HStack(spacing: NestSpacing.xs) {
                    Text(goal.name)
                        .font(.system(size: 14, weight: .semibold)).foregroundStyle(NestColor.text)
                        .lineLimit(1)
                    GoalBadge(text: goal.status.label, tone: goal.status.tone)
                    if goal.saverDeleted { GoalBadge(text: "Deleted at source", tone: .warning) }
                    if goal.isManagedInUp { GoalBadge(text: GoalsPresentation.managedLabel) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Text("\(goal.roundedPercent)%")
                    .font(.system(size: 14, weight: .semibold)).foregroundStyle(NestColor.text)
                    .frame(width: 48, alignment: .trailing)
                GoalProgressBar(percent: goal.percent, tone: goal.status.tone, name: goal.name)
                    .frame(width: 96)
                Text(MoneyFormat.cents(goal.targetCents))
                    .font(.system(size: 14)).monospacedDigit().foregroundStyle(NestColor.text)
                    .frame(width: 96, alignment: .trailing)
                Group {
                    if goal.contributionCents > 0 {
                        GoalFortnightlyAmount(segments: goal.contribution)
                    } else {
                        Color.clear
                    }
                }
                .frame(width: 112, alignment: .trailing)
                HStack(spacing: 4) {
                    if let handle { handle }
                    if !goal.isMaybuy {
                        GoalActionIcon(
                            systemImage: "plus", label: GoalsPresentation.addLineLabel, action: onAddLine)
                    }
                    GoalEditDeleteActions(
                        isManagedInUp: goal.isManagedInUp, onEdit: onEdit, onDelete: onDelete)
                }
            }
            HStack(spacing: 0) {
                GoalSegmentsText(segments: goal.eta, color: NestColor.dimmedText)
                if let saver = goal.saverName {
                    Text(
                        " · From synced saver \(saver)\(goal.saverDeleted ? " \u{2014} deleted at source, relink this goal" : "")"
                    )
                    .font(.system(size: 12)).foregroundStyle(NestColor.dimmedText)
                }
            }
        }
        .padding(.vertical, 6)
        .overlay(alignment: .bottom) { Rectangle().fill(NestColor.border).frame(height: 1) }
    }
}
