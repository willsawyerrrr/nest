import Foundation
import Testing

@testable import Nest

@MainActor
@Suite struct OnboardingTests {
    private final class Server: @unchecked Sendable {
        private let lock = NSLock()
        private var _households = "[]"
        private var _failing: Set<String> = []
        private var _bodies: [String: Data] = [:]
        var households: String {
            get { lock.withLock { _households } }
            set { lock.withLock { _households = newValue } }
        }
        var failing: Set<String> {
            get { lock.withLock { _failing } }
            set { lock.withLock { _failing = newValue } }
        }
        var bodies: [String: Data] { lock.withLock { _bodies } }
        func record(_ name: String, _ body: Data?) { lock.withLock { _bodies[name] = body ?? Data() } }
    }

    private static let household = """
        [{"id":"h","name":"Home","timezone":"Australia/Sydney",\
        "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]
        """

    private func makeData(_ server: Server) -> NestData {
        NestData(
            api: SupabaseAPI(
                baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a",
                accessToken: { "t" },
                send: { request in
                    let name = request.url!.lastPathComponent
                    server.record(name, request.httpBody)
                    let failed = server.failing.contains(name)
                    return (
                        Data((failed ? "{}" : name == "households" ? server.households : "null").utf8),
                        HTTPURLResponse(
                            url: request.url!, statusCode: failed ? 500 : 200, httpVersion: nil,
                            headerFields: nil)!)
                }),
            cache: RowCache(
                directory: FileManager.default.temporaryDirectory
                    .appendingPathComponent("OnboardingTests-\(UUID().uuidString)", isDirectory: true)),
            userID: { "u" })
    }

    private func model(_ data: NestData) -> HouseholdGateModel {
        HouseholdGateModel(data: data, signOut: {})
    }

    @Test func aUserWithoutAHouseholdIsOnboarded() async {
        let model = model(makeData(Server()))
        await model.load()
        #expect(model.state == .onboarding)
    }

    @Test func aMemberGoesStraightIn() async {
        let server = Server()
        server.households = Self.household
        let model = model(makeData(server))
        await model.load()
        #expect(model.state == .ready)
    }

    @Test func aCachedHouseholdOpensTheAppOffline() async {
        let server = Server()
        server.households = Self.household
        let data = makeData(server)
        await model(data).load()
        server.failing = ["households"]
        let model = model(data)
        await model.load()
        #expect(model.state == .ready)
    }

    @Test func aFailedFirstReadOffersARetryRatherThanOnboarding() async {
        let server = Server()
        server.failing = ["households"]
        let model = model(makeData(server))
        await model.load()
        #expect(model.state == .failed(.server))
        server.failing = []
        await model.retry()
        #expect(model.state == .onboarding)
    }

    @Test func creatingSendsTheNamesAndEmptiesTheCache() async throws {
        let server = Server()
        let data = makeData(server)
        let model = model(data)
        await model.load()
        try await model.submit(.create(name: "Home", member: "Ada"))
        let body = try #require(server.bodies["create_household"])
        #expect(
            try JSONDecoder().decode([String: String].self, from: body)
                == ["p_name": "Home", "p_member_name": "Ada"])
        let cached = await data.cache.read(
            Household.self, key: QueryKey(table: Household.table), user: "u")
        #expect(cached == nil)
    }

    @Test func aRefusedJoinThrows() async {
        let server = Server()
        server.failing = ["join_household"]
        let model = model(makeData(server))
        await #expect(throws: NestError.self) {
            try await model.submit(.join(code: "abc", member: "Ada"))
        }
    }

    @Test func aFailedCallThatTookEffectSucceeds() async throws {
        let server = Server()
        server.failing = ["create_household"]
        server.households = Self.household
        try await model(makeData(server)).submit(.create(name: "Home", member: "Ada"))
    }

    @Test func theFormNeedsBothFields() {
        var form = OnboardingForm()
        #expect(form.request == nil)
        form.householdName = " Home "
        #expect(form.request == nil)
        form.memberName = " Ada "
        #expect(form.request == .create(name: "Home", member: "Ada"))
        form.householdName = String(repeating: "a", count: 101)
        #expect(form.request == nil)
        form.mode = .join
        #expect(form.request == nil)
        form.inviteCode = " Ab12cd34 "
        #expect(form.request == .join(code: "ab12cd34", member: "Ada"))
    }
}
