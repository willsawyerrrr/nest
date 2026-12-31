import Foundation
import Testing

@testable import Nest

private enum Fixture {
    static let members = """
        [{"id":"m1","household_id":"h","user_id":"u","name":"Alex","email":null,\
        "date_of_birth":null,"up_connected_at":null,"up_sync_failed_at":null,\
        "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"},\
        {"id":"m2","household_id":"h","user_id":"v","name":"Sam","email":null,\
        "date_of_birth":null,"up_connected_at":"2026-01-01T00:00:00Z","up_sync_failed_at":"2026-02-01T00:00:00Z",\
        "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]
        """
    static let feed = #"[{"household_id":"h","created_at":"2026-01-01T00:00:00Z"}]"#
}

@MainActor
@Suite struct ConnectionsViewModelTests {
    private final class Server: @unchecked Sendable {
        var bodies: [String: String] = [
            "members": Fixture.members, "calendar_feed": Fixture.feed,
            "create_calendar_feed_token": "\"tok en/1\"",
        ]
        var failing: [String: String] = [:]
        private let lock = NSLock()
        private var recorded: [(method: String, name: String, query: String, body: String)] = []
        var requests: [(method: String, name: String, query: String, body: String)] {
            lock.withLock { recorded }
        }
        func record(_ request: URLRequest) {
            lock.withLock {
                recorded.append(
                    (
                        request.httpMethod ?? "", request.url!.lastPathComponent,
                        request.url!.query ?? "",
                        request.httpBody.flatMap { String(data: $0, encoding: .utf8) } ?? ""
                    ))
            }
        }
    }

    private func makeData(_ server: Server, directory: URL) -> NestData {
        NestData(
            api: SupabaseAPI(
                baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a",
                accessToken: { "t" },
                send: { request in
                    let name = request.url!.lastPathComponent
                    server.record(request)
                    let failure = server.failing[name]
                    let status = failure == nil ? 200 : 500
                    return (
                        Data((failure ?? server.bodies[name] ?? "{}").utf8),
                        HTTPURLResponse(
                            url: request.url!, statusCode: status, httpVersion: nil,
                            headerFields: nil)!)
                }),
            cache: RowCache(directory: directory), userID: { "u" })
    }

    private func directory() -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("ConnectionsViewModelTests-\(UUID().uuidString)", isDirectory: true)
    }

    private func model(_ data: NestData) -> ConnectionsViewModel {
        ConnectionsViewModel(data: data, feedBase: URL(string: "https://example.supabase.co")!)
    }

    @Test func loadsMembersAndFeed() async {
        let model = model(makeData(Server(), directory: directory()))
        await model.load()
        let rows = model.state.value
        #expect(rows?.members.map(\.name) == ["Alex", "Sam"])
        #expect(rows?.calendarFeed?.householdId == "h")
        #expect(rows?.member(userID: model.userID)?.name == "Alex")
    }

    @Test func readsOnlyTheCalendarFeedColumns() async {
        let server = Server()
        await model(makeData(server, directory: directory())).load()
        let feed = server.requests.first { $0.name == "calendar_feed" }
        #expect(feed?.query.contains("select=household_id,created_at") == true)
    }

    @Test func aFailureWithNothingCachedIsFailed() async {
        let server = Server()
        server.failing = ["members": "{}"]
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
        server.failing = ["calendar_feed": "{}"]
        let again = model(makeData(server, directory: dir))
        await again.load()
        guard case .loaded(let rows, _, let error) = again.state else {
            Issue.record("not loaded")
            return
        }
        #expect(rows.members.count == 2)
        #expect(error?.code == .server)
    }

    @Test func connectingUpSendsTheTokenThenReloadsMembers() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        await model.connectUp(token: "up:yeah:abc", history: .last3Months)
        let post = try #require(server.requests.first { $0.name == "up-connect" })
        let body = try JSONDecoder().decode([String: String].self, from: Data(post.body.utf8))
        #expect(body == ["token": "up:yeah:abc", "history": "last_3_months"])
        #expect(server.requests.last?.method == "GET")
        #expect(model.upError == nil && !model.upBusy)
    }

    @Test func theHistoryChoicesAreOfferedInOrder() {
        #expect(
            ConnectionsPresentation.upHistoryOptions.map(\.value.rawValue) == [
                "none", "this_month", "last_3_months", "this_financial_year",
                "last_financial_year", "all_time",
            ])
        #expect(
            ConnectionsPresentation.upHistoryOptions.map(\.label) == [
                "Don’t go back", "This month", "Last 3 months", "This financial year",
                "Last financial year", "All time",
            ])
    }

    @Test func aFailedUpConnectReportsFixedCopy() async {
        let server = Server()
        server.failing = ["up-connect": #"{"error":"bad token up:yeah:abc"}"#]
        let model = model(makeData(server, directory: directory()))
        await model.load()
        await model.connectUp(token: "up:yeah:abc", history: .none)
        #expect(model.upError?.code == .server)
        #expect(!(model.upError?.userMessage.contains("abc") ?? true))
    }

    @Test func disconnectingUpCallsTheFunctionThenReloads() async {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        await model.disconnectUp()
        #expect(server.requests.contains { $0.name == "up-disconnect" })
        #expect(server.requests.last?.method == "GET")
    }

    @Test func creatingTheFeedKeepsItsURLsOnceAndRevokingClearsThem() async {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        await model.createFeed()
        #expect(
            model.feedLinks
                == .init(
                    https: "https://example.supabase.co/functions/v1/calendar-ics?token=tok%20en%2F1",
                    webcal: "webcal://example.supabase.co/functions/v1/calendar-ics?token=tok%20en%2F1"))
        await model.revokeFeed()
        #expect(model.feedLinks == nil)
        #expect(server.requests.contains { $0.name == "revoke_calendar_feed_token" })
    }

    @Test func aFailedFeedCallReportsAnError() async {
        let server = Server()
        server.failing = ["create_calendar_feed_token": "{}"]
        let model = model(makeData(server, directory: directory()))
        await model.createFeed()
        #expect(model.feedError?.code == .server && model.feedLinks == nil)
    }
}

@Suite struct ConnectionsPresentationTests {
    private func member(up: String?, failed: String?) throws -> Member {
        let json = """
            {"id":"m","household_id":"h","user_id":"u","name":"A","email":null,"date_of_birth":null,\
            "up_connected_at":\(up.map { "\"\($0)\"" } ?? "null"),\
            "up_sync_failed_at":\(failed.map { "\"\($0)\"" } ?? "null"),\
            "created_at":"2026","updated_at":"2026"}
            """
        return try JSONDecoder().decode(Member.self, from: Data(json.utf8))
    }

    @Test func upStatusPrefersAFailureOverConnected() throws {
        #expect(try ConnectionsPresentation.upStatus(member(up: "t", failed: "t")).label == "Needs reconnecting")
        #expect(try ConnectionsPresentation.upStatus(member(up: "t", failed: nil)).label == "Connected")
        #expect(try ConnectionsPresentation.upStatus(member(up: nil, failed: nil)).label == "Not connected")
        #expect(try ConnectionsPresentation.upStatus(member(up: "t", failed: nil)).tone == .positive)
    }

    @Test func submitLabelFollowsTheReconnectState() {
        #expect(ConnectionsPresentation.upSubmitLabel(needsReconnecting: true) == "Reconnect")
        #expect(ConnectionsPresentation.upSubmitLabel(needsReconnecting: false) == "Connect")
    }
}
