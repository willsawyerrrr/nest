import Foundation
import Testing

@testable import Nest

@MainActor
@Suite struct BackfillReviewTests {
    private final class Server: @unchecked Sendable {
        var offer = #"[{"transactions":1204,"first_on":"2019-03-03","last_on":"2025-06-30"}]"#
        var answerStatus = 200
        private let lock = NSLock()
        private var recorded: [(path: String, body: [String: Any])] = []
        var requests: [(path: String, body: [String: Any])] { lock.withLock { recorded } }

        func respond(_ request: URLRequest) -> (Int, String) {
            let path = request.url!.lastPathComponent
            let json = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) }
            let body = (json as? [String: Any]) ?? [:]
            lock.withLock { recorded.append((path, body)) }
            if path == "answer_backfill_review" {
                return (answerStatus, answerStatus == 200 ? "412" : "{}")
            }
            guard body["p_from"] != nil || body["p_to"] != nil else { return (200, offer) }
            return (200, #"[{"transactions":412,"first_on":"2020-01-01","last_on":"2024-06-30"}]"#)
        }
    }

    private func makeModel(_ server: Server) -> BackfillReviewModel {
        BackfillReviewModel(
            data: NestData(
                api: SupabaseAPI(
                    baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a",
                    accessToken: { "t" },
                    send: { request in
                        let (status, body) = server.respond(request)
                        return (
                            Data(body.utf8),
                            HTTPURLResponse(
                                url: request.url!, statusCode: status, httpVersion: nil,
                                headerFields: nil)!)
                    }),
                cache: RowCache(
                    directory: FileManager.default.temporaryDirectory
                        .appendingPathComponent("BackfillReviewTests-\(UUID().uuidString)")),
                userID: { "u" }))
    }

    @Test func offersEverythingTheHistoryBroughtIn() async throws {
        let model = makeModel(Server())
        await model.load()

        let offer = try #require(model.offer)
        #expect(model.selected == 1204)
        let last = InflowsPresentation.formatIsoDate("2025-06-30")
        #expect(
            BackfillCopy.summary(offer)
                == "Syncing your Up history brought in 1,204 transactions to review, from 3 Mar 2019 to \(last). You can mark them reviewed without checking each one."
        )
        #expect(BackfillCopy.action(model.selected) == "Mark 1,204 reviewed")
    }

    @Test func offersNothingWithNothingToMark() async {
        let server = Server()
        server.offer = #"[{"transactions":0,"first_on":null,"last_on":null}]"#
        let model = makeModel(server)
        await model.load()
        #expect(model.offer == nil)
        #expect(model.selected == nil)
    }

    @Test(arguments: [
        (BackfillScope.until, "p_to", "2025-06-30"), (BackfillScope.since, "p_from", "2019-03-03"),
    ])
    func aScopeStartsAtEverythingAndMarksItsRange(
        scope: BackfillScope, bound: String, start: String
    ) async throws {
        let server = Server()
        let model = makeModel(server)
        await model.load()

        await model.choose(scope)
        #expect(model.day == start)
        await model.pick("2024-06-30")
        #expect(model.selected == 412)

        #expect(await model.answer(.mark))
        let answer = try #require(server.requests.last { $0.path == "answer_backfill_review" })
        #expect(answer.body["p_mark_reviewed"] as? Bool == true)
        #expect(answer.body[bound] as? String == "2024-06-30")
        #expect(answer.body.count == 2)
        #expect(model.offer == nil)
        #expect(model.marked == 412)
        #expect(model.scope == .all)
    }

    @Test func keepingThemMarksNoneWhateverTheRange() async throws {
        let server = Server()
        let model = makeModel(server)
        await model.load()
        await model.choose(.until)

        #expect(await model.answer(.keep))
        let answer = try #require(server.requests.last { $0.path == "answer_backfill_review" })
        #expect(answer.body["p_mark_reviewed"] as? Bool == false)
        #expect(answer.body.count == 1)
        #expect(model.offer == nil)
        #expect(model.marked == nil)
    }

    @Test func anAnswerThatDoesNotSaveLeavesTheOfferOpen() async {
        let server = Server()
        server.answerStatus = 500
        let model = makeModel(server)
        await model.load()

        #expect(await model.answer(.mark) == false)
        #expect(model.failed)
        #expect(model.offer != nil)
        #expect(model.busy == nil)
    }
}
