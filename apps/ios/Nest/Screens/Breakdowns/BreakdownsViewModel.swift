import Foundation
import Observation

/// What the Breakdowns screens render once loaded: the rows and their roll-up.
struct BreakdownsContent: Equatable, Sendable {
    let rows: BreakdownsRows
    let rollups: BreakdownRollups
}

/// Loads the household's breakdowns and items through the cache, rolls them up in
/// the engine and publishes the result for the list and every detail screen.
/// Breakdowns are not sandboxed by planning mode, so their writes are always real.
@MainActor @Observable
final class BreakdownsViewModel {
    private(set) var state: ScreenState<BreakdownsContent> = .loading

    private let data: NestData
    private let rollUp: @Sendable (BreakdownsInput) async throws -> BreakdownRollups

    init(
        data: NestData = .live,
        rollUp: @escaping @Sendable (BreakdownsInput) async throws -> BreakdownRollups =
            ScreenEngine.summariseBreakdowns
    ) {
        self.data = data
        self.rollUp = rollUp
    }

    /// Streams the screen's rows until the fresh fetch lands. Call from `.task`.
    func load() async {
        let stream = RowsCombiner.stream(
            initial: BreakdownsRows(), sources: BreakdownsRows.sources, data: data)
        do {
            for try await snapshot in stream {
                let rollups = try await rollUp(snapshot.rows.input)
                state = .loaded(
                    BreakdownsContent(rows: snapshot.rows, rollups: rollups),
                    isRefreshing: snapshot.isCached, refreshError: nil)
            }
        } catch is CancellationError {
            return
        } catch {
            let failure = (NestError.from(error) as? NestError) ?? NestError(.unknown)
            if let content = state.value {
                state = .loaded(content, isRefreshing: false, refreshError: failure)
            } else {
                state = .failed(failure)
            }
        }
    }

    /// Discards the shown state and loads again.
    func retry() async {
        if state.value == nil { state = .loading }
        await load()
    }

    // MARK: Writes

    /// Adds a generic breakdown in the household, then reloads.
    func createBreakdown(_ input: BreakdownInput) async throws {
        guard let household = state.value?.rows.members.first?.householdId else {
            throw NestError(.invalidRequest)
        }
        try await data.insert(
            Breakdown.self, values: input.insertValues(householdID: household),
            also: Self.lineTables)
        await load()
    }

    /// Saves `input` over the breakdown `id`, then reloads. Its derived line
    /// takes the new name and group.
    func updateBreakdown(id: String, _ input: BreakdownInput) async throws {
        try await data.update(
            Breakdown.self, values: input, filters: [.eq("id", id)], also: Self.lineTables)
        await load()
    }

    /// Removes the breakdown `id`, then reloads. Its items and derived line go with it.
    func deleteBreakdown(id: String) async throws {
        try await data.delete(
            Breakdown.self, filters: [.eq("id", id)],
            also: Self.lineTables.union([BreakdownItem.table]))
        await load()
    }

    /// Adds an item to the breakdown `breakdownID`, then reloads.
    func createItem(breakdownID: String, _ input: BreakdownItemInput) async throws {
        guard
            let household = state.value?.rows.breakdowns.first(where: { $0.id == breakdownID })?
                .householdId
        else { throw NestError(.notFound) }
        try await data.insert(
            BreakdownItem.self,
            values: input.insertValues(breakdownID: breakdownID, householdID: household),
            also: Self.lineTables)
        await load()
    }

    /// Saves `input` over the item `id`, then reloads.
    func updateItem(id: String, _ input: BreakdownItemInput) async throws {
        try await data.update(
            BreakdownItem.self, values: input, filters: [.eq("id", id)], also: Self.lineTables)
        await load()
    }

    /// Removes the item `id`, then reloads.
    func deleteItem(id: String) async throws {
        try await data.delete(BreakdownItem.self, filters: [.eq("id", id)], also: Self.lineTables)
        await load()
    }

    /// What a breakdown or item write touches beyond its own table: the
    /// `budget_line` reconcile trigger rewrites the breakdown's derived line,
    /// which the spend reads count against.
    private static let lineTables: Set<String> = SpendReads.lineWrites.union([BudgetLine.table])
}
