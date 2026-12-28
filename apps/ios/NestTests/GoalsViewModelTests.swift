import Foundation
import Testing

@testable import Nest

@MainActor
@Suite struct GoalsViewModelTests {
    private final class Server: @unchecked Sendable {
        private let lock = NSLock()
        var bodies: [String: String] = [:]
        var failing: Set<String> = []
        private var patches: [String] = []
        var patched: [String] { lock.withLock { patches } }
        func patch(_ body: String) { lock.withLock { patches.append(body) } }
        private var recorded: [String] = []
        var requests: [String] { lock.withLock { recorded } }
        func record(_ request: String) { lock.withLock { recorded.append(request) } }

        var refusesWrites = false
        private var stored: [(id: String, position: Int?)] = []
        /// The queue as the database holds it, served as the `savings_goal` rows once set.
        var queue: [(id: String, position: Int?)] {
            get { lock.withLock { stored } }
            set { lock.withLock { stored = newValue } }
        }
        func move(_ id: String, to position: Int) {
            lock.withLock {
                guard let index = stored.firstIndex(where: { $0.id == id }) else { return }
                stored[index].position = position
            }
        }
    }

    private nonisolated static let stamp = "2026-01-01T00:00:00Z"
    private nonisolated static let goalRow = """
        {"id":"g1","household_id":"h","created_at":"\(stamp)","updated_at":"\(stamp)","name":"Car",\
        "target_amount_cents":500000,"current_balance_cents":100000,"target_date":null,\
        "annual_interest_bps":null,"linked_account_id":null,"planned_contribution_cents":null,\
        "queue_position":null}
        """
    private nonisolated static let managedRow = goalRow.replacingOccurrences(
        of: #""linked_account_id":null"#,
        with: #""linked_account_id":"a1","managed_by":"up","owner_member_id":"m1""#)
    private nonisolated static func managedRow(id: String, position: Int?) -> String {
        managedRow.replacingOccurrences(of: #""id":"g1""#, with: #""id":"\#(id)""#)
            .replacingOccurrences(of: #""name":"Car""#, with: #""name":"\#(id)""#)
            .replacingOccurrences(
                of: #""queue_position":null"#,
                with: #""queue_position":\#(position.map(String.init) ?? "null")"#)
    }
    private static let member = """
        {"household_id":"h","created_at":"\(stamp)","updated_at":"\(stamp)","id":"m1","name":"Ada",\
        "date_of_birth":null,"email":null,"up_connected_at":null,"up_sync_failed_at":null,\
        "user_id":"u-m1"}
        """

    private func makeData(_ server: Server, directory: URL) -> NestData {
        NestData(
            api: SupabaseAPI(
                baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a",
                accessToken: { "t" },
                send: { request in
                    let table = request.url!.path.split(separator: "/").last.map(String.init) ?? ""
                    server.record("\(request.httpMethod ?? "") \(table)")
                    if request.httpMethod == "PATCH", let body = request.httpBody {
                        server.patch(String(decoding: body, as: UTF8.self))
                        if !server.refusesWrites, let id = request.url!.query()?.split(separator: "eq.").last,
                            let position = (try? JSONSerialization.jsonObject(with: body) as? [String: Any])?[
                                "queue_position"] as? Int
                        {
                            server.move(String(id), to: position)
                        }
                    }
                    let failed =
                        server.failing.contains(table) || (server.refusesWrites && request.httpMethod == "PATCH")
                    var body = server.bodies[table] ?? "[]"
                    if table == "savings_goal", !server.queue.isEmpty {
                        body = "[\(server.queue.map(Self.managedRow).joined(separator: ","))]"
                    }
                    return (
                        Data((failed ? "{}" : body).utf8),
                        HTTPURLResponse(
                            url: request.url!, statusCode: failed ? 500 : 200, httpVersion: nil,
                            headerFields: nil)!)
                }),
            cache: RowCache(directory: directory), userID: { "u-m1" })
    }

    private func directory() -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("GoalsViewModelTests-\(UUID().uuidString)", isDirectory: true)
    }

    private func planning() -> PlanningStore {
        PlanningStore(defaults: UserDefaults(suiteName: "GoalsViewModelTests-\(UUID().uuidString)")!)
    }

    private func model(_ data: NestData, planning: PlanningStore? = nil) -> GoalsViewModel {
        GoalsViewModel(
            data: data,
            overview: { input in
                BudgetOverview(
                    lines: input.lines.map { _ in .init(fortnightlyCents: 0, annualCents: 0) },
                    groups: .init(needs: 0, wants: 0, discretionary: 0, savings: 0, investments: 0),
                    allowances: [])
            },
            queue: { input in
                GoalQueueProjection(
                    active: input.active.map { _ in
                        GoalProjection(
                            remainingCents: 0, alreadyMet: true, fortnightsToTarget: nil,
                            projectedCompletionDate: nil, requiredFortnightlyContributionCents: nil)
                    },
                    queued: input.queued.map {
                        QueuedGoalProjection(
                            remainingCents: 400000,
                            alreadyMet: $0.goal.currentBalanceCents >= $0.goal.targetAmountCents, fortnightsToTarget: nil,
                            projectedCompletionDate: nil, requiredFortnightlyContributionCents: nil,
                            projectedStartDate: nil)
                    })
            },
            now: { Date(timeIntervalSince1970: 1_796_083_200) }, planning: planning ?? self.planning())
    }

    @Test func aHouseholdWithNoGoalsIsToldHowTheyWork() async throws {
        let server = Server()
        server.bodies["savings_goal"] = "[]"
        server.bodies["members"] = "[\(Self.member)]"
        let model = model(makeData(server, directory: directory()))
        await model.load()
        let content = try #require(model.state.value)
        #expect(GoalsPresentation(content: content).emptyMessage == GoalsPresentation.noGoalsMessage)
    }

    @Test func loadsEveryTableThenListsTheQueuedGoal() async {
        let server = Server()
        server.bodies["savings_goal"] = "[\(Self.goalRow)]"
        server.bodies["members"] = "[\(Self.member)]"
        let model = model(makeData(server, directory: directory()))
        await model.load()
        guard case .loaded(let content, let isRefreshing, let error) = model.state else {
            Issue.record("not loaded")
            return
        }
        #expect(!isRefreshing && error == nil)
        #expect(content.householdID == "h")
        let presentation = GoalsPresentation(content: content)
        #expect(presentation.queued.map(\.name) == ["Car"])
        #expect(presentation.emptyMessage == GoalsPresentation.noFundedGoalsMessage)
        #expect(
            Set(server.requests) == [
                "GET savings_goal", "GET budget_line", "GET accounts_with_balance", "GET members",
                "GET households",
            ])
    }

    @Test func aFailureWithNothingCachedIsFailed() async {
        let server = Server()
        server.failing = ["budget_line"]
        let model = model(makeData(server, directory: directory()))
        await model.load()
        guard case .failed(let error) = model.state else {
            Issue.record("not failed")
            return
        }
        #expect(error.code == .server)
    }

    @Test func aFailedRefreshKeepsTheCachedGoals() async {
        let server = Server()
        server.bodies["savings_goal"] = "[\(Self.goalRow)]"
        let dir = directory()
        await model(makeData(server, directory: dir)).load()
        server.failing = ["budget_line"]
        let again = model(makeData(server, directory: dir))
        await again.load()
        guard case .loaded(let content, _, let error) = again.state else {
            Issue.record("not loaded")
            return
        }
        #expect(content.rows.savingsGoals.map(\.id) == ["g1"])
        #expect(error?.code == .server)
    }

    @Test func aRealEditPatchesTheRowThenReloads() async throws {
        let server = Server()
        server.bodies["savings_goal"] = "[\(Self.goalRow)]"
        server.bodies["members"] = "[\(Self.member)]"
        let model = model(makeData(server, directory: directory()))
        await model.load()
        let goal = try #require(model.state.value?.rows.savingsGoals.first)
        try await model.update(id: "g1", input: GoalInput(goal, queuePosition: 3))
        #expect(server.requests.contains("PATCH savings_goal"))
        try await model.remove(id: "g1")
        #expect(server.requests.contains("DELETE savings_goal"))
        try await model.create(GoalDraft().input(queuePosition: nil))
        #expect(server.requests.contains("POST savings_goal"))
    }

    @Test func reorderWritesOnlyTheGoalsThatMoved() async throws {
        let server = Server()
        let second = Self.goalRow.replacingOccurrences(of: "\"g1\"", with: "\"g2\"")
            .replacingOccurrences(of: "\"queue_position\":null", with: "\"queue_position\":1")
        let first = Self.goalRow.replacingOccurrences(
            of: "\"queue_position\":null", with: "\"queue_position\":0")
        server.bodies["savings_goal"] = "[\(first),\(second)]"
        server.bodies["members"] = "[\(Self.member)]"
        let model = model(makeData(server, directory: directory()))
        await model.load()
        let before = server.requests.filter { $0 == "PATCH savings_goal" }.count
        await model.reorder(["g1", "g2"])
        #expect(server.requests.filter { $0 == "PATCH savings_goal" }.count == before)
        await model.reorder(["g2", "g1"])
        #expect(server.requests.filter { $0 == "PATCH savings_goal" }.count == before + 2)
        #expect(Set(server.patched) == [#"{"queue_position":0}"#, #"{"queue_position":1}"#])
    }

    private func queueModel(_ server: Server, planning: PlanningStore? = nil) async -> GoalsViewModel {
        server.queue = (1...6).map { ("g\($0)", nil) }
        server.bodies["members"] = "[\(Self.member)]"
        let model = model(makeData(server, directory: directory()), planning: planning)
        await model.load()
        return model
    }

    private func queued(_ model: GoalsViewModel) -> [String] {
        model.state.value.map { GoalsPresentation(content: $0).queued.map(\.id) } ?? []
    }

    @Test func theFirstReorderPlacesEveryUnplacedGoal() async {
        let server = Server()
        let model = await queueModel(server)
        #expect(queued(model) == ["g1", "g2", "g3", "g4", "g5", "g6"])
        let order = ["g2", "g3", "g1", "g4", "g5", "g6"]
        await model.reorder(order)
        #expect(server.queue.sorted { $0.position ?? .max < $1.position ?? .max }.map(\.id) == order)
        #expect(server.queue.compactMap(\.position).sorted() == Array(0..<6))
        #expect(queued(model) == order)
        #expect(model.reorderError == nil)
    }

    @Test func aReorderShowsAtOnceAndOneMadeMeanwhileIsSavedToo() async {
        let server = Server()
        let model = await queueModel(server)
        let first = Task { await model.reorder(["g2", "g1", "g3", "g4", "g5", "g6"]) }
        while queued(model).first == "g1" { await Task.yield() }
        let order = ["g3", "g2", "g1", "g4", "g5", "g6"]
        await model.reorder(order)
        #expect(queued(model) == order)
        await first.value
        #expect(queued(model) == order)
        #expect(server.queue.sorted { $0.position ?? .max < $1.position ?? .max }.map(\.id) == order)
    }

    @Test func reachedGoalsLeaveUpcomingAndKeepTheirSlotsThroughAReorder() async throws {
        let server = Server()
        let row = { (id: String, position: Int, balance: Int) in
            Self.goalRow.replacingOccurrences(of: "\"g1\"", with: "\"\(id)\"")
                .replacingOccurrences(of: "\"queue_position\":null", with: "\"queue_position\":\(position)")
                .replacingOccurrences(
                    of: #""current_balance_cents":\d+"#, with: "\"current_balance_cents\":\(balance)",
                    options: .regularExpression)
        }
        server.bodies["savings_goal"] =
            "[\(row("g1", 0, 0)),\(row("g2", 1, 99_999_999)),\(row("g3", 2, 0)),\(row("g4", 3, 0))]"
        server.bodies["members"] = "[\(Self.member)]"
        let store = planning()
        let model = model(makeData(server, directory: directory()), planning: store)
        await model.load()
        store.enter()
        await model.load()

        let presentation = GoalsPresentation(content: try #require(model.state.value))
        #expect(presentation.active.isEmpty)
        #expect(presentation.queued.map(\.id) == ["g1", "g3", "g4"])
        #expect(presentation.reached.map(\.id) == ["g2"])
        #expect(presentation.reached.first?.status.label == "Reached")
        #expect(presentation.reordered(dragging: "g1", over: "g1") == nil)
        #expect(presentation.reordered(dragging: "g1", over: "g2") == nil)

        let order = try #require(presentation.reordered(dragging: "g4", over: "g1"))
        #expect(order == ["g4", "g2", "g1", "g3"])
        await model.reorder(order)
        await model.load()
        let moved = GoalsPresentation(content: try #require(model.state.value))
        #expect(moved.queued.map(\.id) == ["g4", "g1", "g3"])
        #expect(moved.queueOrder == order)
    }

    @Test func aFailedReorderSaysSoAndRestoresTheOrder() async {
        let server = Server()
        let model = await queueModel(server)
        server.refusesWrites = true
        await model.reorder(["g2", "g1", "g3", "g4", "g5", "g6"])
        #expect(model.reorderError == GoalsViewModel.reorderFailure)
        #expect(queued(model) == ["g1", "g2", "g3", "g4", "g5", "g6"])
        server.refusesWrites = false
        await model.reorder(["g2", "g1", "g3", "g4", "g5", "g6"])
        #expect(model.reorderError == nil)
        #expect(queued(model).first == "g2")
    }

    @Test func planningModeReordersUnplacedGoalsInTheSandbox() async {
        let server = Server()
        let store = planning()
        let model = await queueModel(server, planning: store)
        store.enter()
        await model.load()
        let order = ["g6", "g1", "g2", "g3", "g4", "g5"]
        await model.reorder(order)
        #expect(queued(model) == order)
        await model.load()
        #expect(queued(model) == order)
        #expect(store.state.layer(.savingsGoal).updates.count == 6)
        #expect(server.patched.isEmpty)
    }

    @Test func aManagedGoalsSettingsLeaveItsDetailsAlone() async throws {
        let server = Server()
        server.bodies["savings_goal"] = "[\(Self.managedRow)]"
        server.bodies["members"] = "[\(Self.member)]"
        let store = planning()
        let model = model(makeData(server, directory: directory()), planning: store)
        await model.load()
        var draft = GoalDraft(goal: try #require(model.state.value?.rows.savingsGoals.first))
        draft.interestRate = "4.5"
        try await model.update(id: "g1", settings: draft.settings)
        let body = try #require(server.patched.first)
        let sent = try #require(JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any])
        #expect(Set(sent.keys) == ["annual_interest_bps", "planned_contribution_cents"])
        #expect(sent["annual_interest_bps"] as? Int == 450)

        store.enter()
        try await model.update(id: "g1", settings: draft.settings)
        #expect(
            store.state.layer(.savingsGoal).updates["g1"] == [
                "annual_interest_bps": .int(450), "planned_contribution_cents": .null,
            ])
    }

    @Test func aManagedGoalIsMarkedAndNeverAsksToBeRelinked() async throws {
        let server = Server()
        server.bodies["savings_goal"] = "[\(Self.managedRow)]"
        server.bodies["members"] = "[\(Self.member)]"
        let model = model(makeData(server, directory: directory()))
        await model.load()
        let content = try #require(model.state.value)
        let goal = try #require(content.rows.savingsGoals.first)
        let row = try #require(GoalsPresentation(content: content).queued.first)
        #expect(goal.isManagedInUp && row.isManagedInUp && !row.saverDeleted)
    }

    @Test func planningModeKeepsEditsInTheSandbox() async throws {
        let server = Server()
        server.bodies["savings_goal"] = "[\(Self.goalRow)]"
        server.bodies["members"] = "[\(Self.member)]"
        let store = planning()
        let model = model(makeData(server, directory: directory()), planning: store)
        await model.load()
        store.enter()
        try await model.create(GoalDraft(goal: try #require(model.state.value?.rows.savingsGoals.first)).input(queuePosition: nil))
        try await model.update(
            id: "g1",
            input: GoalInput(try #require(model.state.value?.rows.savingsGoals.first), queuePosition: 4))
        try await model.remove(id: "g1")
        #expect(!server.requests.contains { $0.hasPrefix("POST") || $0.hasPrefix("PATCH") || $0.hasPrefix("DELETE") })
        let layer = store.state.layer(.savingsGoal)
        #expect(layer.creates.count == 1)
        #expect(layer.deletes == ["g1"])
    }

    @Test func aFailedUpSyncSaysSo() async {
        let server = Server()
        server.failing = ["up-sync"]
        let model = model(makeData(server, directory: directory()))
        await model.syncFromUp()
        #expect(model.syncError == GoalsViewModel.syncFailure)
        #expect(!model.isSyncing)
    }
}
