import Foundation
import Observation

/// What the Budget and Allowance screens render once loaded.
struct BudgetContent: Equatable, Sendable {
    let rows: BudgetRows
    let overview: BudgetOverview
    /// The signed-in member, the only one whose allowance shows what is drawn.
    let currentMemberID: String?
    let now: Date
}

/// Loads the household's budget rows through the cache, runs the figures in the
/// engine and publishes the result. Budget and Allowance share it: each screen
/// projects `BudgetContent` its own way. Budget-line writes go to the database,
/// or into the planning sandbox while planning mode is on; allowances,
/// breakdowns and temporary items are not sandboxed, so their writes are always real.
@MainActor @Observable
final class BudgetViewModel {
    private(set) var state: ScreenState<BudgetContent> = .loading
    /// The Budget screen's line order, persisted as it changes.
    var lineSort: BudgetLineSort {
        didSet { lineSort.store(in: defaults) }
    }

    private let data: NestData
    private let overview: @Sendable (BudgetOverviewInput) async throws -> BudgetOverview
    private let now: @Sendable () -> Date
    private let planning: PlanningStore
    private let defaults: UserDefaults

    init(
        data: NestData = .live,
        overview: @escaping @Sendable (BudgetOverviewInput) async throws -> BudgetOverview =
            ScreenEngine.budgetOverview,
        now: @escaping @Sendable () -> Date = Date.init,
        planning: PlanningStore = .shared,
        defaults: UserDefaults = .standard
    ) {
        self.planning = planning
        self.defaults = defaults
        lineSort = BudgetLineSort.stored(in: defaults)
        self.data = data
        self.overview = overview
        self.now = now
    }

    /// Streams the screen's rows until the fresh fetch lands. Call from `.task`.
    func load() async {
        let instant = now()
        let userID = try? await data.userID()
        let year = await data.financialYear(containing: instant)
        let stream = RowsCombiner.stream(
            initial: BudgetRows(),
            sources: BudgetRows.sources(financialYear: year),
            data: data)
        do {
            for try await snapshot in stream {
                planning.select(household: snapshot.rows.members.first?.householdId)
                let rows =
                    planning.state.active ? snapshot.rows.sandboxed(by: planning.state) : snapshot.rows
                let figures = try await overview(rows.input(now: instant))
                let content = BudgetContent(
                    rows: rows, overview: figures,
                    currentMemberID: rows.members.first { $0.userId == userID }?.id,
                    now: instant)
                state = .loaded(content, isRefreshing: snapshot.isCached, refreshError: nil)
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

    /// Whether planning mode is on, where a derived line is read-only: its edit
    /// writes a breakdown, which the sandbox does not cover.
    var isPlanning: Bool { planning.isActive }

    // MARK: Writes

    /// Adds a manual budget line, then reloads.
    func createLine(_ input: BudgetLineInput) async throws {
        guard let household = state.value?.rows.members.first?.householdId else {
            throw NestError(.invalidRequest)
        }
        if planning.isActive {
            planning.create(
                .budgetLine, row: Self.sandboxRow(input, household: household, now: now()))
        } else {
            try await data.insert(
                BudgetLine.self, values: input.insertValues(householdID: household),
                also: SpendReads.lineWrites)
        }
        await load()
    }

    /// Saves `input` over the line `id`, then reloads.
    func updateLine(id: String, _ input: BudgetLineInput) async throws {
        if planning.isActive {
            planning.update(.budgetLine, id: id, patch: PlanningLayer.json(of: input) ?? [:])
        } else {
            try await data.update(
                BudgetLine.self, values: input.updateValues, filters: [.eq("id", id)],
                also: SpendReads.lineWrites)
        }
        await load()
    }

    /// Removes the line `id`, then reloads. The database refuses a line spending
    /// has counted toward (`budget_line_has_spend`); stop budgeting for it instead.
    func deleteLine(id: String) async throws {
        if planning.isActive {
            planning.delete(.budgetLine, id: id)
        } else {
            try await data.delete(
                BudgetLine.self, filters: [.eq("id", id)],
                also: SpendReads.lineWrites)
        }
        await load()
    }

    /// Stops budgeting for the line `id` from `retirement.retireOn`, handing the
    /// household default to `retirement.newDefaultLineId` where it is the
    /// default, then reloads. Never sandboxed.
    func retireLine(id: String, _ retirement: BudgetLineRetirement) async throws {
        try await data.call(
            "retire_budget_line",
            params: RetireParams(
                budgetLineID: id, retireOn: retirement.retireOn,
                newDefaultLineID: retirement.newDefaultLineId),
            invalidating: Self.lifespanTables)
        await load()
    }

    /// Changes the line `id` from `day`: it stops that day and a replacement
    /// with `input`'s fields starts, carrying its rules. Never sandboxed.
    func changeLine(id: String, from day: String, _ input: BudgetLineInput) async throws {
        try await data.call(
            "change_budget_line_from",
            params: BudgetLineChangeParams(budgetLineID: id, changeOn: day, input: input),
            invalidating: Self.lifespanTables)
        await load()
    }

    /// What retiring or changing a line touches.
    private static let lifespanTables: Set<String> = SpendRulesViewModel.invalidated.union(
        SpendReads.lineWrites
    ).union([BudgetLine.table, HouseholdDefaultBudgetLine.table])

    /// Saves a derived line's edit, as the PWA's `useDerivedLineEditor`: a generic
    /// line's name and group go to its breakdown and the line, a gift line's group
    /// to the line alone (its name stays partition-derived), and the funding
    /// account to the line unless a gift member line's reconcile owns it.
    func updateDerivedLine(_ line: BudgetLine, _ values: DerivedLineValues) async throws {
        guard line.isGiftLine || line.breakdownId != nil else { return }
        if !line.isGiftLine, let breakdown = line.breakdownId {
            try await data.update(
                Breakdown.self, values: BreakdownPatch(name: values.name, lineGroup: values.group),
                filters: [.eq("id", breakdown)], also: [BudgetLine.table])
        }
        var input = BudgetLineInput(line)
        input.lineGroup = values.group
        if !line.isGiftLine { input.name = values.name }
        if line.giftRecipientMemberId == nil { input.destinationAccountId = values.destinationAccountId }
        try await data.update(BudgetLine.self, values: input, filters: [.eq("id", line.id)])
        await load()
    }

    /// Saves `input` over the allowance `id`, then reloads.
    func updateAllowance(id: String, _ input: MemberAllowanceInput) async throws {
        try await data.update(MemberAllowance.self, values: input, filters: [.eq("id", id)])
        await load()
    }

    /// Adds a temporary item, then reloads. Temporary items are not sandboxed.
    func createTemporaryItem(_ input: TemporaryItemInput) async throws {
        guard let household = state.value?.rows.members.first?.householdId else {
            throw NestError(.invalidRequest)
        }
        try await data.insert(TemporaryItem.self, values: input.insertValues(householdID: household))
        await load()
    }

    /// Saves `input` over the temporary item `id`, then reloads.
    func updateTemporaryItem(id: String, _ input: TemporaryItemInput) async throws {
        try await data.update(TemporaryItem.self, values: input, filters: [.eq("id", id)])
        await load()
    }

    /// Removes the temporary item `id`, then reloads.
    func deleteTemporaryItem(id: String) async throws {
        try await data.delete(TemporaryItem.self, filters: [.eq("id", id)])
        await load()
    }

    /// The household's local day as an ISO date, a new temporary item's default target.
    var today: String { (state.value?.rows ?? BudgetRows()).today(at: now()) }

    /// A whole budget line row for the sandbox: the input's columns plus the ones
    /// the database would set.
    static func sandboxRow(_ input: BudgetLineInput, household: String, now: Date) -> JSONRow {
        var row = PlanningLayer.json(of: input) ?? [:]
        let stamp = now.formatted(.iso8601)
        row["id"] = .string(UUID().uuidString.lowercased())
        row["household_id"] = .string(household)
        row["created_at"] = .string(stamp)
        row["updated_at"] = .string(stamp)
        return row
    }
}

private struct RetireParams: Encodable, Sendable {
    let budgetLineID: String
    let retireOn: String
    let newDefaultLineID: String?

    enum CodingKeys: String, CodingKey {
        case budgetLineID = "p_budget_line_id"
        case retireOn = "p_retire_on"
        case newDefaultLineID = "p_new_default_budget_line_id"
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(budgetLineID, forKey: .budgetLineID)
        try c.encode(retireOn, forKey: .retireOn)
        try c.encodeIfPresent(newDefaultLineID, forKey: .newDefaultLineID)
    }
}

/// `change_budget_line_from`'s arguments: the replacement takes every field of
/// `input` (bar its start, which is the change day), each detail stated so the
/// replacement clears what the form cleared.
struct BudgetLineChangeParams: Encodable, Sendable {
    let budgetLineID: String
    let changeOn: String
    let input: BudgetLineInput

    enum CodingKeys: String, CodingKey {
        case budgetLineID = "p_budget_line_id"
        case changeOn = "p_change_on"
        case lineGroup = "p_line_group"
        case name = "p_name"
        case amountCents = "p_amount_cents"
        case frequency = "p_frequency"
        case intervalCount = "p_interval_count"
        case details = "p_details"
    }

    enum DetailKeys: String, CodingKey {
        case goalId = "goal_id"
        case destinationAccountId = "destination_account_id"
        case allowanceMemberId = "allowance_member_id"
        case managementUrl = "management_url"
        case foreignCurrency = "foreign_currency"
        case foreignAmountCents = "foreign_amount_cents"
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(budgetLineID, forKey: .budgetLineID)
        try c.encode(changeOn, forKey: .changeOn)
        try c.encode(input.lineGroup, forKey: .lineGroup)
        try c.encode(input.name, forKey: .name)
        try c.encode(input.amountCents, forKey: .amountCents)
        try c.encode(input.frequency, forKey: .frequency)
        try c.encodeIfPresent(input.intervalCount, forKey: .intervalCount)
        var details = c.nestedContainer(keyedBy: DetailKeys.self, forKey: .details)
        try details.encode(input.goalId, forKey: .goalId)
        try details.encode(input.destinationAccountId, forKey: .destinationAccountId)
        try details.encode(input.allowanceMemberId, forKey: .allowanceMemberId)
        try details.encode(input.managementUrl, forKey: .managementUrl)
        try details.encode(input.foreignCurrency, forKey: .foreignCurrency)
        try details.encode(input.foreignAmountCents, forKey: .foreignAmountCents)
    }
}

/// The breakdown columns a generic derived line's edit writes.
private struct BreakdownPatch: Encodable, Sendable {
    let name: String
    let lineGroup: BudgetGroup

    enum CodingKeys: String, CodingKey {
        case name
        case lineGroup = "line_group"
    }
}
