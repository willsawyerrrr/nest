import Foundation
import Observation

/// The fields a goal form supplies, written to `savings_goal` exactly as the PWA
/// writes them. Every key is sent, `null` included, so clearing a field clears
/// the column.
struct GoalInput: Encodable, Equatable, Sendable {
    var name: String
    var targetAmountCents: Int
    var targetDate: String?
    var currentBalanceCents: Int
    var linkedAccountId: String?
    var annualInterestBps: Int?
    var queuePosition: Int?
    var plannedContributionCents: Int?

    enum CodingKeys: String, CodingKey {
        case name
        case targetAmountCents = "target_amount_cents"
        case targetDate = "target_date"
        case currentBalanceCents = "current_balance_cents"
        case linkedAccountId = "linked_account_id"
        case annualInterestBps = "annual_interest_bps"
        case queuePosition = "queue_position"
        case plannedContributionCents = "planned_contribution_cents"
    }

    /// A stored goal as a complete input, with `queuePosition` overridden when given.
    init(_ goal: SavingsGoal, queuePosition: Int? = nil) {
        name = goal.name
        targetAmountCents = goal.targetAmountCents
        targetDate = goal.targetDate
        currentBalanceCents = goal.currentBalanceCents
        linkedAccountId = goal.linkedAccountId
        annualInterestBps = goal.annualInterestBps
        self.queuePosition = queuePosition ?? goal.queuePosition
        plannedContributionCents = goal.plannedContributionCents
    }

    init(
        name: String, targetAmountCents: Int, targetDate: String?, currentBalanceCents: Int,
        linkedAccountId: String?, annualInterestBps: Int?, queuePosition: Int?,
        plannedContributionCents: Int?
    ) {
        self.name = name
        self.targetAmountCents = targetAmountCents
        self.targetDate = targetDate
        self.currentBalanceCents = currentBalanceCents
        self.linkedAccountId = linkedAccountId
        self.annualInterestBps = annualInterestBps
        self.queuePosition = queuePosition
        self.plannedContributionCents = plannedContributionCents
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(name, forKey: .name)
        try container.encode(targetAmountCents, forKey: .targetAmountCents)
        try container.encode(targetDate, forKey: .targetDate)
        try container.encode(currentBalanceCents, forKey: .currentBalanceCents)
        try container.encode(linkedAccountId, forKey: .linkedAccountId)
        try container.encode(annualInterestBps, forKey: .annualInterestBps)
        try container.encode(queuePosition, forKey: .queuePosition)
        try container.encode(plannedContributionCents, forKey: .plannedContributionCents)
    }
}

/// The settings a member keeps on a goal Up manages. Both keys are always sent, so
/// clearing a field clears the column.
struct GoalSettings: Encodable, Equatable, Sendable {
    var annualInterestBps: Int?
    var plannedContributionCents: Int?

    enum CodingKeys: String, CodingKey {
        case annualInterestBps = "annual_interest_bps"
        case plannedContributionCents = "planned_contribution_cents"
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(annualInterestBps, forKey: .annualInterestBps)
        try container.encode(plannedContributionCents, forKey: .plannedContributionCents)
    }
}

/// A goal's place in the Upcoming queue.
private struct GoalPosition: Encodable, Sendable {
    let queuePosition: Int

    enum CodingKeys: String, CodingKey {
        case queuePosition = "queue_position"
    }
}

/// A new goal's insert body: the input plus the household.
private struct GoalInsert: Encodable, Sendable {
    let input: GoalInput
    let householdID: String

    func encode(to encoder: Encoder) throws {
        try input.encode(to: encoder)
        var container = encoder.container(keyedBy: Key.self)
        try container.encode(householdID, forKey: Key("household_id"))
    }

    struct Key: CodingKey {
        let stringValue: String
        var intValue: Int? { nil }
        init(_ value: String) { stringValue = value }
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }
}

/// Loads the household's goals through the cache, runs the projections in the
/// engine, publishes the result, and writes goal changes: to the database, or
/// into the planning sandbox while it is on.
@MainActor @Observable
final class GoalsViewModel {
    static let syncFailure = "Could not refresh from Up. Try again."
    static let reorderFailure = "Could not reorder the goals. Please try again."

    private(set) var state: ScreenState<GoalsContent> = .loading
    private(set) var isSyncing = false
    private(set) var syncError: String?
    /// Why the last reorder failed.
    private(set) var reorderError: String?
    /// The queue order being saved, laid over rows loaded meanwhile.
    private var savingOrder: [String]?

    private let data: NestData
    private let engine: GoalsEngine
    private let now: @Sendable () -> Date
    private let planning: PlanningStore

    init(
        data: NestData = .live,
        overview: @escaping @Sendable (BudgetOverviewInput) async throws -> BudgetOverview =
            ScreenEngine.budgetOverview,
        queue: @escaping @Sendable (GoalQueueInput) async throws -> GoalQueueProjection =
            ScreenEngine.projectGoalQueue,
        now: @escaping @Sendable () -> Date = Date.init,
        planning: PlanningStore = .shared
    ) {
        self.data = data
        engine = GoalsEngine(overview: overview, queue: queue)
        self.now = now
        self.planning = planning
    }

    /// Streams the screen's rows until the fresh fetch lands. Call from `.task`.
    func load() async {
        let instant = now()
        let stream = RowsCombiner.stream(initial: GoalsRows(), sources: GoalsRows.sources, data: data)
        do {
            for try await snapshot in stream {
                planning.select(household: snapshot.rows.members.first?.householdId)
                let sandboxing = planning.state.active
                let rows = sandboxing ? snapshot.rows.sandboxed(by: planning.state) : saving(snapshot.rows)
                let figures = try await engine.figures(for: rows, now: instant)
                var baseline: GoalsBaseline?
                if sandboxing {
                    baseline = try await engine.baseline(real: snapshot.rows, sandboxed: rows, now: instant)
                }
                state = .loaded(
                    GoalsContent(
                        rows: sandboxing ? rows : saving(rows), figures: figures, baseline: baseline,
                        householdID: snapshot.rows.members.first?.householdId, now: instant),
                    isRefreshing: snapshot.isCached, refreshError: nil)
            }
        } catch is CancellationError {
            return
        } catch {
            fail(error)
        }
    }

    /// Discards the shown state and loads again.
    func retry() async {
        if state.value == nil { state = .loading }
        await load()
    }

    private func fail(_ error: Error) {
        let failure = (NestError.from(error) as? NestError) ?? NestError(.unknown)
        if let content = state.value {
            state = .loaded(content, isRefreshing: false, refreshError: failure)
        } else {
            state = .failed(failure)
        }
    }

    // MARK: Writes

    /// Adds a goal.
    func create(_ input: GoalInput) async throws {
        if planning.state.active {
            guard var row = PlanningLayer.json(of: input) else { throw NestError(.invalidRequest) }
            let stamp = SummaryRows.iso(now())
            row["id"] = .string(UUID().uuidString.lowercased())
            row["household_id"] = .string(planning.householdID ?? state.value?.householdID ?? "")
            row["created_at"] = .string(stamp)
            row["updated_at"] = .string(stamp)
            planning.create(.savingsGoal, row: row)
            return
        }
        guard let household = state.value?.householdID else { throw NestError(.invalidRequest) }
        try await data.insert(SavingsGoal.self, values: GoalInsert(input: input, householdID: household))
        await load()
    }

    /// Saves changes to a goal.
    func update(id: String, input: GoalInput) async throws {
        try await write(input, to: id)
    }

    /// Saves the planning settings of a goal Up manages.
    func update(id: String, settings: GoalSettings) async throws {
        try await write(settings, to: id)
    }

    private func write<Values: Encodable & Sendable>(_ values: Values, to id: String) async throws {
        if planning.state.active {
            guard let patch = PlanningLayer.json(of: values) else { throw NestError(.invalidRequest) }
            planning.update(.savingsGoal, id: id, patch: patch)
            return
        }
        try await data.update(SavingsGoal.self, values: values, filters: [.eq("id", id)])
        await load()
    }

    /// Deletes a goal.
    func remove(id: String) async throws {
        if planning.state.active {
            planning.delete(.savingsGoal, id: id)
            return
        }
        try await data.delete(SavingsGoal.self, filters: [.eq("id", id)])
        await load()
    }

    /// Rewrites the queued goals' positions to `orderedIDs`, writing only the goals that
    /// moved. The order shows at once; one given while another is saving is saved after
    /// it. A failure restores the stored order and sets `reorderError`.
    func reorder(_ orderedIDs: [String]) async {
        guard let content = state.value else { return }
        reorderError = nil
        var stored = content.rows.queuePositions
        if planning.state.active {
            for (id, values) in Self.moves(to: orderedIDs, from: stored) {
                if let patch = PlanningLayer.json(of: values) {
                    planning.update(.savingsGoal, id: id, patch: patch)
                }
            }
            show(positions: Self.positions(orderedIDs))
            return
        }
        let isSaving = savingOrder != nil
        savingOrder = orderedIDs
        show(positions: Self.positions(orderedIDs))
        if isSaving { return }
        defer { savingOrder = nil }
        while let order = savingOrder {
            do {
                try await save(Self.moves(to: order, from: stored))
            } catch {
                savingOrder = nil
                reorderError = Self.reorderFailure
                show(positions: stored)
                await load()
                return
            }
            stored.merge(Self.positions(order)) { $1 }
            await load()
            if savingOrder == order { return }
        }
    }

    /// `rows` in the order being saved, if any.
    private func saving(_ rows: GoalsRows) -> GoalsRows {
        savingOrder.map { rows.positioned(Self.positions($0)) } ?? rows
    }

    private static func positions(_ orderedIDs: [String]) -> [String: Int?] {
        Dictionary(orderedIDs.enumerated().map { ($1, $0) }, uniquingKeysWith: { $1 })
    }

    private static func moves(to orderedIDs: [String], from stored: [String: Int?]) -> [(String, GoalPosition)] {
        orderedIDs.enumerated().compactMap { position, id in
            guard let current = stored[id], current != position else { return nil }
            return (id, GoalPosition(queuePosition: position))
        }
    }

    private func save(_ moves: [(String, GoalPosition)]) async throws {
        let data = data
        try await withThrowingTaskGroup(of: Void.self) { group in
            for (id, values) in moves {
                group.addTask {
                    try await data.update(SavingsGoal.self, values: values, filters: [.eq("id", id)])
                }
            }
            try await group.waitForAll()
        }
    }

    /// Shows the loaded goals at `positions`, keeping their figures until the next load.
    private func show(positions: [String: Int?]) {
        guard case .loaded(let content, let isRefreshing, let refreshError) = state else { return }
        state = .loaded(
            GoalsContent(
                rows: content.rows.positioned(positions), figures: content.figures,
                baseline: content.baseline, householdID: content.householdID, now: content.now),
            isRefreshing: isRefreshing, refreshError: refreshError)
    }

    /// Pulls fresh Up balances, then reloads.
    func syncFromUp() async {
        isSyncing = true
        syncError = nil
        defer { isSyncing = false }
        do {
            struct Ignored: Decodable { init(from decoder: Decoder) throws {} }
            let _: Ignored = try await Telemetry.withSpan("up-sync") { _ in
                try await data.api.invoke("up-sync")
            }
            Log.sync.info("Up sync finished")
            await load()
        } catch {
            Log.sync.failure("Up sync failed", error)
            syncError = Self.syncFailure
        }
    }
}

extension GoalsRows {
    /// Every goal's queue position by id, `nil` for one never placed.
    var queuePositions: [String: Int?] {
        Dictionary(savingsGoals.map { ($0.id, $0.queuePosition) }, uniquingKeysWith: { $1 })
    }

    /// The rows with each goal in `positions` at its position there.
    func positioned(_ positions: [String: Int?]) -> GoalsRows {
        var rows = self
        for index in rows.savingsGoals.indices {
            if let position = positions[rows.savingsGoals[index].id] {
                rows.savingsGoals[index].queuePosition = position
            }
        }
        return rows
    }

    /// The rows with the sandbox laid over the two tables it covers here.
    func sandboxed(by state: PlanningState) -> GoalsRows {
        var rows = self
        rows.budgetLines = state.layer(.budgetLine).apply(to: budgetLines)
        rows.savingsGoals = state.layer(.savingsGoal).apply(to: savingsGoals)
        return rows
    }
}
