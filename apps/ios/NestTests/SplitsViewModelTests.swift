import Foundation
import Testing

@testable import Nest

private enum SplitsFixtures {
    static let routes = PaySplitRoutes(
        accounts: [
            .init(
                accountId: "a1", weeklyCents: 198_00, fortnightlyCents: 396_00, monthlyCents: 858_00,
                lines: [
                    .init(
                        id: "b1", name: "Rent", weeklyCents: 198_00, fortnightlyCents: 396_00,
                        monthlyCents: 858_00)
                ])
        ], unassigned: .init(weeklyCents: 0, fortnightlyCents: 0, monthlyCents: 0))
}

@MainActor
@Suite struct SplitsViewModelTests {
    private struct Request: Sendable, Equatable {
        let method: String
        let path: String
        let query: String
        let body: String
    }

    private final class Server: @unchecked Sendable {
        private let lock = NSLock()
        var bodies: [String: String] = [:]
        var failing: Set<String> = []
        private var recorded: [Request] = []
        var requests: [Request] { lock.withLock { recorded } }
        func record(_ request: Request) { lock.withLock { recorded.append(request) } }
        func writes() -> [Request] { requests.filter { $0.method != "GET" } }
    }

    private func makeData(_ server: Server, directory: URL) -> NestData {
        NestData(
            api: SupabaseAPI(
                baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a",
                accessToken: { "t" },
                send: { request in
                    let name = request.url!.path.split(separator: "/").last.map(String.init) ?? ""
                    server.record(
                        Request(
                            method: request.httpMethod ?? "",
                            path: request.url!.path,
                            query: request.url!.query ?? "",
                            body: String(decoding: request.httpBody ?? Data(), as: UTF8.self)))
                    let failed = server.failing.contains(name)
                    return (
                        Data((failed ? "{}" : server.bodies[name] ?? "[]").utf8),
                        HTTPURLResponse(
                            url: request.url!, statusCode: failed ? 500 : 200, httpVersion: nil,
                            headerFields: nil)!)
                }),
            cache: RowCache(directory: directory), userID: { "u-m1" })
    }

    private func directory() -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("SplitsViewModelTests-\(UUID().uuidString)", isDirectory: true)
    }

    private func model(_ data: NestData) -> SplitsViewModel {
        SplitsViewModel(
            data: data, route: { _ in SplitsFixtures.routes },
            now: { Date(timeIntervalSince1970: 1_796_083_200) })
    }

    @Test func loadsEveryTableThenShowsTheRoutes() async {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        #expect(model.state.value?.routes == SplitsFixtures.routes)
        guard case .loaded(_, let isRefreshing, let error) = model.state else {
            Issue.record("not loaded")
            return
        }
        #expect(!isRefreshing && error == nil)
        #expect(
            Set(server.requests.map { $0.path.split(separator: "/").last.map(String.init) ?? "" })
                == [
                    "budget_line", "savings_goal", "account_directory", "super_profile",
                    "pay_split", "households", "members", "member_allowance",
                    "household_pay_cycle", "inflows",
                ])
    }

    @Test func aFailureWithNothingCachedIsFailed() async {
        let server = Server()
        server.failing = ["pay_split"]
        let model = model(makeData(server, directory: directory()))
        await model.load()
        guard case .failed(let error) = model.state else {
            Issue.record("not failed")
            return
        }
        #expect(error.code == .server)
    }

    @Test func aFailedRefreshKeepsTheCachedRoutes() async {
        let server = Server()
        let dir = directory()
        await model(makeData(server, directory: dir)).load()
        server.failing = ["pay_split"]
        let again = model(makeData(server, directory: dir))
        await again.load()
        guard case .loaded(let content, _, let error) = again.state else {
            Issue.record("not loaded")
            return
        }
        #expect(content.routes == SplitsFixtures.routes)
        #expect(error?.code == .server)
    }

    @Test func routesThePlanOfTheNextPayday() async throws {
        let server = Server()
        let line = { (id: String, name: String, starts: String, retired: String) in
            """
            {"id":"\(id)","household_id":"h","name":"\(name)","line_group":"needs","amount_cents":10000,
            "frequency":"fortnightly","starts_on":"\(starts)","retired_on":\(retired),
            "is_gift_line":false,"created_at":"","updated_at":""}
            """
        }
        server.bodies["budget_line"] =
            "[\(line("old", "Rent", "2026-01-01", "\"2026-12-05\"")),\(line("new", "Rent", "2026-12-05", "null")),\(line("ending", "Storage", "2026-01-01", "\"2026-12-08\""))]"
        let routed = Routed()
        let model = SplitsViewModel(
            data: makeData(server, directory: directory()),
            route: {
                routed.set($0.lines.map(\.id))
                return SplitsFixtures.routes
            },
            nextPay: { _ in NextPay(day: "2026-12-10", cadence: .fortnightly, payday: "2026-12-10") },
            now: { Date(timeIntervalSince1970: 1_796_083_200) })
        await model.load()
        #expect(routed.ids == ["new"])
        let content = try #require(model.state.value)
        let presentation = SplitsPresentation(content: content)
        #expect(presentation.intro.contains("for your pay on 10 Dec 2026"))
        #expect(
            presentation.endingMessage == "These splits leave out Storage (ends 7 Dec 2026).")
    }

    private final class Routed: @unchecked Sendable {
        private let lock = NSLock()
        private var stored: [String] = []
        var ids: [String] { lock.withLock { stored } }
        func set(_ ids: [String]) { lock.withLock { stored = ids } }
    }

    @Test func readsTheCadenceInForceForTheNextPay() async {
        let server = Server()
        server.bodies["household_pay_cycle"] = """
            [{"household_id":"h","valid_from":"1970-01-01","cadence":"fortnightly","payday_anchor":null,"created_at":""},
            {"household_id":"h","valid_from":"2026-11-15","cadence":"monthly","payday_anchor":"2026-11-15","created_at":""},
            {"household_id":"h","valid_from":"2027-01-04","cadence":"weekly","payday_anchor":"2027-01-04","created_at":""}]
            """
        let model = model(makeData(server, directory: directory()))
        await model.load()
        #expect(model.state.value?.cadence == .monthly)
    }

    @Test func confirmingRecordsTheSplitAndItsCadence() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        await model.confirm(accountID: "a1", ConfirmedSplit(cents: 870_00, cadence: .monthly))
        let write = try #require(server.writes().first)
        #expect(write.method == "POST" && write.path.hasSuffix("/rest/v1/rpc/confirm_pay_split"))
        let body = try #require(
            JSONSerialization.jsonObject(with: Data(write.body.utf8)) as? [String: Any])
        #expect(body["p_account_id"] as? String == "a1")
        #expect(body["p_cents"] as? Int == 870_00)
        #expect(body["p_cadence"] as? String == "monthly")
        #expect(model.actionError == nil)
    }

    @Test func clearingDeletesTheAccountsSplit() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        await model.clear(accountID: "a1")
        let write = try #require(server.writes().first)
        #expect(write.method == "DELETE" && write.path.hasSuffix("/rest/v1/pay_split"))
        #expect(write.query == "account_id=eq.a1")
    }

    @Test func settingThePayAccountCallsTheRPCAndClearingSendsNull() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        await model.setPayAccount("a2")
        await model.setPayAccount(nil)
        let writes = server.writes()
        #expect(
            writes.map(\.path).allSatisfy { $0.hasSuffix("/rest/v1/rpc/set_household_pay_account") })
        #expect(writes.map(\.body) == [#"{"p_account_id":"a2"}"#, #"{"p_account_id":null}"#])
    }

    @Test func aFailedWriteSurfacesAFixedMessageAndKeepsTheScreen() async {
        let server = Server()
        server.failing = ["set_household_pay_account"]
        let model = model(makeData(server, directory: directory()))
        await model.load()
        await model.setPayAccount("a2")
        #expect(model.actionError?.code == .server)
        #expect(model.state.value?.routes == SplitsFixtures.routes)
    }
}
