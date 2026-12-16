import Foundation
import Testing

@testable import Nest

private enum Rollups {
    static let value = BreakdownRollups(
        totals: [.init(breakdownId: "b1", annualCents: 5_200_00, fortnightlyCents: 200_00)],
        items: [.init(itemId: "i1", fortnightlyCents: 150_00)])

    static let breakdownJSON = """
        [{"id":"b1","household_id":"h","name":"Utilities","line_group":"needs","kind":"generic",\
        "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]
        """
    static let itemJSON = """
        [{"id":"i1","household_id":"h","breakdown_id":"b1","name":"Power","amount_cents":30000,\
        "frequency":"monthly","interval_count":null,\
        "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]
        """
    static let memberJSON = """
        [{"id":"m1","household_id":"h","user_id":"u","name":"Alex","date_of_birth":null,\
        "up_sync_failed_at":null,\
        "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]
        """
}

@MainActor
@Suite struct BreakdownsViewModelTests {
    private final class Server: @unchecked Sendable {
        var bodies: [String: String] = [
            "breakdown": Rollups.breakdownJSON, "breakdown_item": Rollups.itemJSON,
            "members": Rollups.memberJSON,
        ]
        var failing: Set<String> = []
        private let lock = NSLock()
        private var recorded: [String] = []
        private var recordedWrites: [Write] = []
        var paths: [String] { lock.withLock { recorded } }
        var writes: [Write] { lock.withLock { recordedWrites } }
        func record(_ path: String) { lock.withLock { recorded.append(path) } }
        func record(_ write: Write) { lock.withLock { recordedWrites.append(write) } }
    }

    /// A non-GET request: its method, table, query and JSON body.
    struct Write {
        let method: String
        let table: String
        let query: String
        let body: [String: Any]
    }

    private func makeData(_ server: Server, directory: URL) -> NestData {
        NestData(
            api: SupabaseAPI(
                baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a",
                accessToken: { "t" },
                send: { request in
                    let table = request.url!.path.split(separator: "/").last.map(String.init) ?? ""
                    server.record(table)
                    if request.httpMethod != "GET" {
                        let body = request.httpBody.flatMap {
                            try? JSONSerialization.jsonObject(with: $0) as? [String: Any]
                        }
                        server.record(
                            Write(
                                method: request.httpMethod ?? "", table: table,
                                query: request.url?.query ?? "", body: body ?? [:]))
                        return (
                            Data("[]".utf8),
                            HTTPURLResponse(
                                url: request.url!, statusCode: 201, httpVersion: nil,
                                headerFields: nil)!)
                    }
                    let failed = server.failing.contains(table)
                    return (
                        Data((failed ? "{}" : server.bodies[table] ?? "[]").utf8),
                        HTTPURLResponse(
                            url: request.url!, statusCode: failed ? 500 : 200, httpVersion: nil,
                            headerFields: nil)!)
                }),
            cache: RowCache(directory: directory), userID: { "u" })
    }

    private func directory() -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("BreakdownsViewModelTests-\(UUID().uuidString)", isDirectory: true)
    }

    private func model(_ data: NestData) -> BreakdownsViewModel {
        BreakdownsViewModel(data: data, rollUp: { _ in Rollups.value })
    }

    @Test func loadsBothTablesThenShowsTheRollup() async {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        #expect(model.state.value?.rollups == Rollups.value)
        #expect(model.state.value?.rows.breakdowns.map(\.name) == ["Utilities"])
        guard case .loaded(_, let isRefreshing, let error) = model.state else {
            Issue.record("not loaded")
            return
        }
        #expect(!isRefreshing && error == nil)
        #expect(Set(server.paths) == ["breakdown", "breakdown_item", "members"])
    }

    @Test func createsAGenericBreakdownInTheHousehold() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        try await model.createBreakdown(BreakdownInput(name: "Pets", lineGroup: .wants))
        let write = try #require(server.writes.first)
        #expect(write.method == "POST" && write.table == "breakdown")
        #expect(write.body["name"] as? String == "Pets")
        #expect(write.body["line_group"] as? String == "wants")
        #expect(write.body["kind"] as? String == "generic")
        #expect(write.body["household_id"] as? String == "h")
    }

    @Test func updatesAndDeletesABreakdownById() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        try await model.updateBreakdown(id: "b1", BreakdownInput(name: "Bills", lineGroup: .needs))
        try await model.deleteBreakdown(id: "b1")
        let writes = server.writes
        #expect(writes.map(\.method) == ["PATCH", "DELETE"])
        #expect(writes.allSatisfy { $0.table == "breakdown" && $0.query.contains("id=eq.b1") })
        #expect(writes.first?.body["name"] as? String == "Bills")
    }

    @Test func addsAnItemToItsBreakdownsHousehold() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        try await model.createItem(
            breakdownID: "b1",
            BreakdownItemInput(name: "Gas", amountCents: 90_00, frequency: .quarterly))
        let write = try #require(server.writes.first)
        #expect(write.method == "POST" && write.table == "breakdown_item")
        #expect(write.body["breakdown_id"] as? String == "b1")
        #expect(write.body["household_id"] as? String == "h")
        #expect(write.body["amount_cents"] as? Int == 90_00)
        #expect(write.body["interval_count"] is NSNull)
    }

    @Test func updatesAndDeletesAnItemById() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        try await model.updateItem(
            id: "i1",
            BreakdownItemInput(
                name: "Power", amountCents: 120_00, frequency: .everyNWeeks, intervalCount: 6))
        try await model.deleteItem(id: "i1")
        let writes = server.writes
        #expect(writes.map(\.method) == ["PATCH", "DELETE"])
        #expect(writes.allSatisfy { $0.table == "breakdown_item" && $0.query.contains("id=eq.i1") })
        #expect(writes.first?.body["interval_count"] as? Int == 6)
    }

    @Test func anItemForAMissingBreakdownIsRefused() async {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        await #expect(throws: NestError.self) {
            try await model.createItem(
                breakdownID: "gone",
                BreakdownItemInput(name: "Gas", amountCents: 1_00, frequency: .weekly))
        }
        #expect(server.writes.isEmpty)
    }

    @Test func aFailureWithNothingCachedIsFailed() async {
        let server = Server()
        server.failing = ["breakdown_item"]
        let model = model(makeData(server, directory: directory()))
        await model.load()
        guard case .failed(let error) = model.state else {
            Issue.record("not failed")
            return
        }
        #expect(error.code == .server)
    }

    @Test func aFailedRefreshKeepsTheCachedRows() async {
        let server = Server()
        let dir = directory()
        await model(makeData(server, directory: dir)).load()
        server.failing = ["breakdown"]
        let again = model(makeData(server, directory: dir))
        await again.load()
        guard case .loaded(let content, _, let error) = again.state else {
            Issue.record("not loaded")
            return
        }
        #expect(content.rollups == Rollups.value)
        #expect(error?.code == .server)
    }
}

@Suite struct BreakdownsPresentationTests {
    private func content() throws -> BreakdownsContent {
        let rows = BreakdownsRows(
            breakdowns: try JSONDecoder().decode(
                [Breakdown].self, from: Data(Rollups.breakdownJSON.utf8)),
            items: try JSONDecoder().decode([BreakdownItem].self, from: Data(Rollups.itemJSON.utf8)))
        return BreakdownsContent(rows: rows, rollups: Rollups.value)
    }

    @Test func labelsTheGroupAndTotals() throws {
        let row = try #require(BreakdownsPresentation(content: content()).rows.first)
        #expect(row.groupLabel == "Needs")
        #expect(row.annualCents == 5_200_00 && row.fortnightlyCents == 200_00)
    }

    @Test func detailListsTheBreakdownsItemsWithTheirFortnightlyFigure() throws {
        let detail = try #require(BreakdownsPresentation(content: content()).detail(id: "b1"))
        #expect(detail.items.map(\.name) == ["Power"])
        #expect(detail.items.first?.frequencyLabel == "Monthly")
        #expect(detail.items.first?.fortnightlyCents == 150_00)
    }

    @Test func aMissingBreakdownHasNoDetail() throws {
        #expect(try BreakdownsPresentation(content: content()).detail(id: "gone") == nil)
    }

    @Test func labelsFrequenciesLikeThePWA() {
        func label(_ frequency: Frequency, _ interval: Int? = nil) -> String {
            BreakdownsPresentation.frequencyLabel(frequency, interval: interval)
        }
        #expect(label(.weekly) == "Weekly")
        #expect(label(.biannual) == "Biannually")
        #expect(label(.annual) == "Annually")
        #expect(label(.everyNWeeks, 4) == "Every 4 weeks")
        #expect(label(.everyNWeeks, 1) == "Every week")
        #expect(label(.everyNMonths, 1) == "Every month")
        #expect(label(.everyNMonths) == "Every N months")
    }
}

@Suite struct BreakdownFormStateTests {
    private func breakdown() throws -> Breakdown {
        try #require(
            JSONDecoder().decode([Breakdown].self, from: Data(Rollups.breakdownJSON.utf8)).first)
    }

    @Test func aNewBreakdownNeedsANameAndStartsInNeeds() {
        var form = BreakdownFormState()
        #expect(form.group == .needs && !form.canSubmit)
        form.name = "  Pets  "
        #expect(form.input == BreakdownInput(name: "Pets", lineGroup: .needs))
    }

    @Test func anEditSavesOnlyAChange() throws {
        var form = BreakdownFormState(initial: try breakdown())
        #expect(!form.canSubmit)
        form.name = "Utilities "
        #expect(!form.canSubmit)
        form.group = .wants
        #expect(form.input == BreakdownInput(name: "Utilities", lineGroup: .wants))
        form.name = " "
        #expect(form.input == nil)
    }

    @Test func aNewItemIsFortnightlyAndNeedsANameAndAmount() {
        var form = BreakdownItemFormState()
        #expect(form.frequency == .fortnightly && !form.isEditing && !form.canSubmit)
        form.name = "Vet"
        #expect(!form.canSubmit)
        form.amount = "-1"
        #expect(!form.canSubmit)
        form.amount = "0"
        #expect(
            form.input == BreakdownItemInput(name: "Vet", amountCents: 0, frequency: .fortnightly))
    }

    @Test func anEveryNCadenceNeedsAWholeInterval() {
        var form = BreakdownItemFormState()
        form.name = "Flea treatment"
        form.amount = "45.50"
        form.frequency = .everyNWeeks
        #expect(!form.canSubmit)
        form.interval = "1.5"
        #expect(!form.canSubmit)
        form.interval = "0"
        #expect(!form.canSubmit)
        form.interval = "6"
        #expect(form.input?.intervalCount == 6 && form.input?.amountCents == 45_50)
        form.frequency = .monthly
        #expect(form.input?.intervalCount == nil)
    }

    @Test func anEditOpensOnTheItem() throws {
        let item = try #require(
            JSONDecoder().decode([BreakdownItem].self, from: Data(Rollups.itemJSON.utf8)).first)
        let form = BreakdownItemFormState(initial: item)
        #expect(form.isEditing && form.name == "Power" && form.amount == "300.00")
        #expect(form.frequency == .monthly && form.interval.isEmpty)
    }
}
