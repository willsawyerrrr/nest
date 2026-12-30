import Foundation
import Testing

@testable import Nest

enum ReviewFixtures {
    static let stamp = "\"created_at\":\"2026-01-01T00:00:00Z\",\"updated_at\":\"2026-01-01T00:00:00Z\""

    static func transaction(
        _ id: String, description: String = "Cafe Lune", category: String? = "restaurants-and-cafes",
        reviewedAt: String? = nil, flaggedAt: String? = nil, status: String = "settled",
        coveredFrom: String? = nil
    ) -> String {
        func value(_ s: String?) -> String { s.map { "\"\($0)\"" } ?? "null" }
        return """
            {"id":"\(id)","household_id":"h","account_id":"a1","amount_cents":-4250,\
            "category_id":null,"description":"\(description)","external_category":\(value(category)),\
            "external_category_since":"2026-03-01T12:00:00+00:00","external_parent_category":null,\
            "is_categorizable":true,"transaction_type":null,"deep_link_url":"up://transaction/\(id)",\
            "up_message":null,"up_note":"Brunch","performing_customer_name":null,\
            "reviewed_at":\(value(reviewedAt)),"reviewed_by_member_id":null,\
            "category_flagged_wrong_at":\(value(flaggedAt)),"category_flagged_wrong_by_member_id":null,\
            "covered_from_account_id":\(value(coveredFrom)),\
            "external_id":"up-\(id)","kind":"expense","member_id":null,"notes":null,\
            "posted_at":"2026-11-20T02:30:00+00:00","source":"up","status":"\(status)",\(stamp)}
            """
    }

    static let categories = """
        [{"id":"good-life","name":"Good Life","parent_id":null},\
        {"id":"restaurants-and-cafes","name":"Restaurants & Cafes","parent_id":"good-life"},\
        {"id":"gifts-and-charity","name":"Gifts & Charity","parent_id":"good-life"}]
        """
    static let budgetLines = """
        [{"id":"g","household_id":"h","name":"Groceries","line_group":"needs","amount_cents":10000,\
        "frequency":"weekly","interval_count":null,"allowance_member_id":null,"breakdown_id":null,\
        "destination_account_id":null,"gift_recipient_member_id":null,"goal_id":null,\
        "is_gift_line":false,"management_url":null,"retired_on":null,"starts_on":null,\
        "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]
        """
    static let resolution = """
        [{"transaction_id":"t1","posted_at":"2026-11-20T02:30:00+00:00","status":"settled",\
        "target_kind":"budget_line","budget_line_id":"g","allowance_member_id":null,\
        "amount_cents":4250,"reason":"rule","rule_id":"s1","rule_version":1}]
        """
    static let accounts = """
        [{"id":"a1","household_id":"h","name":"💸 Spending","owner_member_id":null,\
        "source":"up","type":"transaction","deleted_from_source_at":null}]
        """
}

@MainActor
@Suite struct TransactionReviewViewModelTests {
    private final class Server: @unchecked Sendable {
        var list = "[\(ReviewFixtures.transaction("t1"))]"
        var focused = "[]"
        var deductions = "[]"
        var resolution = "[]"
        var failing: Set<String> = []
        /// A status and body answered by `up-categorise`.
        var categorise: (Int, String) = (200, "{}")
        var reviewStatus = 200
        /// Transactions `review_transaction` refuses.
        var refusedReviews: Set<String> = []
        private let lock = NSLock()
        private var recorded: [(path: String, query: String, body: [String: Any])] = []
        var requests: [(path: String, query: String, body: [String: Any])] {
            lock.withLock { recorded }
        }

        func respond(_ request: URLRequest) -> (Int, String) {
            let path = request.url!.path.split(separator: "/").last.map(String.init) ?? ""
            let query = request.url!.query ?? ""
            let json = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) }
            lock.withLock { recorded.append((path, query, (json as? [String: Any]) ?? [:])) }
            if failing.contains(path) { return (500, "{}") }
            switch path {
            case "transactions": return (200, query.contains("id=eq.") ? focused : list)
            case "up_category": return (200, ReviewFixtures.categories)
            case "account_directory": return (200, ReviewFixtures.accounts)
            case "deduction": return (200, deductions)
            case "spend_resolution": return (200, resolution)
            case "budget_line": return (200, ReviewFixtures.budgetLines)
            case "up-categorise": return categorise
            case "review_transaction":
                let id = (json as? [String: Any])?["p_transaction_id"] as? String ?? ""
                return (refusedReviews.contains(id) ? 500 : reviewStatus, "{}")
            default: return (200, "[]")
            }
        }
    }

    private func makeData(_ server: Server) -> NestData {
        NestData(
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
                    .appendingPathComponent("TransactionReviewTests-\(UUID().uuidString)")),
            userID: { "u" })
    }

    private let focusID = "11111111-2222-3333-4444-555555555555"

    @Test func loadsTheUnreviewedCategorisableUpTransactionsNewestFirst() async throws {
        let server = Server()
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        let presentation = try #require(model.state.value)
        #expect(presentation.rows.map(\.id) == ["t1"])
        #expect(presentation.rows.first?.meta == "Spending · 20 Nov 2026")
        let list = try #require(server.requests.first { $0.path == "transactions" })
        #expect(list.query.contains("source=eq.up"))
        #expect(list.query.contains("is_categorizable=eq.true"))
        #expect(list.query.contains("reviewed_at=is.null"))
        #expect(list.query.contains("order=posted_at.desc"))
        #expect(list.query.contains("limit=100"))
        #expect(!server.requests.contains { $0.query.contains("id=eq.") })
    }

    @Test func offersCreateDeductionOnAnOutflowWithNoDeduction() async throws {
        let server = Server()
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        let row = try #require(model.state.value?.rows.first)
        #expect(!row.hasDeduction)
        let draft = try #require(row.deductionDraft)
        #expect(draft.transactionID == "t1")
        #expect(draft.description == "Cafe Lune")
        #expect(draft.amountCents == 4_250)
        let read = try #require(server.requests.first { $0.path == "deduction" })
        #expect(read.query.contains("transaction_id=not.is.null"))
    }

    @Test func aTransactionWithADeductionIsMarkedAndOffersNoSecond() async throws {
        let server = Server()
        server.deductions = """
            [{"id":"d1","household_id":"h","member_id":"m1","financial_year":2027,\
            "description":"Cafe Lune","amount_cents":4250,"full_amount_cents":4250,\
            "work_use_percent":100,"deduction_date":"2026-11-20","basis":"amount",\
            "category":"work_expense","distance_km":null,"work_from_home_hours":null,\
            "group_id":null,"transaction_id":"t1",\(ReviewFixtures.stamp)}]
            """
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        let row = try #require(model.state.value?.rows.first)
        #expect(row.hasDeduction)
        #expect(row.deductionDraft == nil)
    }

    @Test func anInflowOffersNoDeduction() async throws {
        let server = Server()
        server.list = "[\(ReviewFixtures.transaction("t1").replacingOccurrences(of: "-4250", with: "4250"))]"
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()
        #expect(model.state.value?.rows.first?.deductionDraft == nil)
    }

    @Test func leadsWithTheFocusedTransactionEvenOnceReviewed() async throws {
        let server = Server()
        server.focused = "[\(ReviewFixtures.transaction(focusID, description: "Dymocks", reviewedAt: "2026-11-21T00:00:00Z"))]"
        let model = TransactionReviewViewModel(focusID: focusID, data: makeData(server))
        await model.load()

        let presentation = try #require(model.state.value)
        #expect(presentation.rows.map(\.id) == [focusID, "t1"])
        #expect(presentation.focusedID == focusID)
        #expect(presentation.rows.first?.reviewed == true)
    }

    @Test func theFocusedTransactionLeavesTheListOnceReviewed() async throws {
        let server = Server()
        server.focused = "[\(ReviewFixtures.transaction(focusID))]"
        let model = TransactionReviewViewModel(focusID: focusID.uppercased(), data: makeData(server))
        await model.load()

        _ = await model.review(transactionID: "t1", note: "")
        #expect(model.state.value?.focusedID == focusID)

        #expect(await model.review(transactionID: focusID, note: "") == .saved)
        let presentation = try #require(model.state.value)
        #expect(presentation.rows.map(\.id) == ["t1"])
        #expect(presentation.focusedID == nil)
    }

    @Test(arguments: [false, true])
    func theFocusedTransactionLeavesTheListOnceABulkActionReviewsIt(categorise: Bool) async {
        let server = Server()
        server.focused = "[\(ReviewFixtures.transaction(focusID))]"
        server.categorise = (200, "{\"results\":[{\"transaction_id\":\"\(focusID)\"}]}")
        server.refusedReviews = [focusID]
        let model = TransactionReviewViewModel(focusID: focusID, data: makeData(server))
        await model.load()
        func run() async -> [BulkFailure] {
            categorise
                ? await model.categoriseMany([focusID], categoryID: "gifts-and-charity")
                : await model.reviewMany([focusID])
        }

        #expect(await run().map(\.id) == [focusID])
        #expect(model.state.value?.focusedID == focusID)

        server.refusedReviews = []
        #expect(await run().isEmpty)
        #expect(model.state.value?.rows.map(\.id) == ["t1"])
    }

    @Test func ignoresAFocusIdThatIsNotAUUID() async {
        let server = Server()
        let model = TransactionReviewViewModel(focusID: "nope", data: makeData(server))
        await model.load()
        #expect(model.state.value?.focusedID == nil)
        #expect(!server.requests.contains { $0.query.contains("id=eq.") })
    }

    @Test func aFailureWithNothingShownIsFailed() async {
        let server = Server()
        server.failing = ["up_category"]
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()
        guard case .failed(let error) = model.state else {
            Issue.record("not failed")
            return
        }
        #expect(error.code == .server)
    }

    @Test func aFailedRefreshKeepsTheShownRows() async {
        let server = Server()
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()
        server.failing = ["account_directory"]
        await model.load()
        guard case .loaded(let presentation, _, let error) = model.state else {
            Issue.record("not loaded")
            return
        }
        #expect(presentation.rows.count == 1)
        #expect(error?.code == .server)
    }

    @Test func confirmsWithTheNoteLeavingTheCategoryAlone() async throws {
        let server = Server()
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        let outcome = await model.review(transactionID: "t1", note: "Dinner")

        #expect(outcome == .saved)
        #expect(!server.requests.contains { $0.path == "up-categorise" })
        let review = try #require(server.requests.first { $0.path == "review_transaction" })
        #expect(review.body["p_transaction_id"] as? String == "t1")
        #expect(review.body["p_note"] as? String == "Dinner")
    }

    @Test func setsTheCategoryOnUpBeforeRecordingTheReview() async throws {
        let server = Server()
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        let outcome = await model.review(
            transactionID: "t1", note: "", category: .set("gifts-and-charity"))

        #expect(outcome == .saved)
        let paths = server.requests.map(\.path)
        let categorise = try #require(paths.firstIndex(of: "up-categorise"))
        let review = try #require(paths.firstIndex(of: "review_transaction"))
        #expect(categorise < review)
        let body = server.requests[categorise].body
        #expect(body["transaction_id"] as? String == "t1")
        #expect(body["category_id"] as? String == "gifts-and-charity")
    }

    @Test func clearsTheCategoryWithAnExplicitNull() async throws {
        let server = Server()
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        _ = await model.review(transactionID: "t1", note: "", category: .set(nil))

        let body = try #require(server.requests.first { $0.path == "up-categorise" }?.body)
        #expect(body["category_id"] is NSNull)
    }

    @Test func leavesTheTransactionUnreviewedWhenUpRefusesTheCategory() async {
        let server = Server()
        server.categorise = (429, #"{"code":"up_rate_limited","error":"upstream copy"}"#)
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        let outcome = await model.review(transactionID: "t1", note: "", category: .set("x"))

        #expect(outcome == .failed(code: "up_rate_limited"))
        #expect(!server.requests.contains { $0.path == "review_transaction" })
    }

    @Test func leavesTheTransactionUnreviewedWhenUpTookTheCategoryButNestCouldNot() async {
        let server = Server()
        server.categorise = (500, #"{"code":"save_failed","error":"x"}"#)
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        let outcome = await model.review(transactionID: "t1", note: "", category: .set("x"))

        #expect(outcome == .failed(code: "save_failed"))
        #expect(!server.requests.contains { $0.path == "review_transaction" })
    }

    @Test func aFailedReviewHasNoCode() async {
        let server = Server()
        server.reviewStatus = 500
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        #expect(await model.review(transactionID: "t1", note: "") == .failed(code: nil))
    }

    @Test func saysWhereEachTransactionCountsAndSendsItElsewhere() async throws {
        let server = Server()
        server.resolution = ReviewFixtures.resolution
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        let counts = try #require(model.state.value?.rows.first?.countsToward)
        #expect(counts.summary == "Counts toward Groceries")
        #expect(counts.detail == "By a rule")
        let read = try #require(server.requests.first { $0.path == "spend_resolution" })
        #expect(read.body["p_transaction_ids"] as? [String] == ["t1"])

        #expect(await model.spendChoice(.choose(.notBudgeted), transactionID: "t1") == nil)
        let set = try #require(server.requests.first { $0.path == "set_transaction_spend_target" })
        #expect(set.body["p_transaction_id"] as? String == "t1")
        #expect(set.body["p_target_kind"] as? String == "not_budgeted")
        #expect(set.body["p_budget_line_id"] == nil)

        #expect(await model.spendChoice(.choose(nil), transactionID: "t1") == nil)
        #expect(server.requests.contains { $0.path == "clear_transaction_spend_target" })
    }

    @Test func promptsForANewPayeeAndMakesItARuleFromItsPostingDay() async throws {
        let server = Server()
        server.resolution = ReviewFixtures.resolution.replacingOccurrences(
            of: #""reason":"rule""#, with: #""reason":"default""#)
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        let counts = try #require(model.state.value?.rows.first?.countsToward)
        #expect(counts.prompt == .newPayee(payee: "Cafe Lune"))
        let read = try #require(server.requests.first { $0.path == "payee_spend_choices" })
        #expect(read.body["p_payees"] as? [String] == ["cafe lune"])

        #expect(
            await model.spendChoice(
                .makeRule(payee: "Cafe Lune", target: .budgetLine("g"), applyFrom: counts.postedOn),
                transactionID: "t1") == nil)
        let create = try #require(server.requests.first { $0.path == "create_spend_rule" })
        #expect(create.body["p_description_pattern"] as? String == "Cafe Lune")
        #expect(create.body["p_description_match"] as? String == "equals")
        #expect(create.body["p_apply_from"] as? String == counts.postedOn)
        #expect(!server.requests.contains { $0.path == "set_transaction_spend_target" })
    }

    @Test func promptsNothingWhenThePayeeHistoryCannotBeRead() async throws {
        let server = Server()
        server.resolution = ReviewFixtures.resolution.replacingOccurrences(
            of: #""reason":"rule""#, with: #""reason":"default""#)
        server.failing = ["payee_spend_choices"]
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        let counts = try #require(model.state.value?.rows.first?.countsToward)
        #expect(counts.prompt == nil)
    }

    @Test func aRefusedSpendChoiceReturnsItsFixedCopy() async {
        let server = Server()
        server.failing = ["set_transaction_spend_target"]
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()
        #expect(
            await model.spendChoice(.choose(.budgetLine("g")), transactionID: "t1")
                == NestError(.server).userMessage)
    }

    @Test func reloadsAfterAReview() async {
        let server = Server()
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()
        server.list = "[]"

        _ = await model.review(transactionID: "t1", note: "")

        #expect(model.state.value?.rows.isEmpty == true)
    }

    @Test func marksManyReviewedKeepingEachNoteAndReportsTheRefused() async {
        let server = Server()
        server.refusedReviews = ["t2"]
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        let failed = await model.reviewMany(["t1", "t2", "t3"])

        #expect(failed == [BulkFailure(id: "t2", code: nil)])
        let reviews = server.requests.filter { $0.path == "review_transaction" }
        #expect(Set(reviews.compactMap { $0.body["p_transaction_id"] as? String }) == ["t1", "t2", "t3"])
        #expect(reviews.allSatisfy { $0.body["p_note"] == nil })
    }

    @Test func setsOneCategoryOnManyInOneRequestReviewingOnlyThoseUpTook() async throws {
        let server = Server()
        server.categorise = (
            200,
            #"{"category_id":"groceries","parent_category_id":"home","results":[{"transaction_id":"t1"},{"transaction_id":"t2","code":"up_rejected"},{"transaction_id":"t3"}]}"#
        )
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        let failed = await model.categoriseMany(["t1", "t2", "t3"], categoryID: "groceries")

        #expect(failed == [BulkFailure(id: "t2", code: "up_rejected")])
        let categorise = server.requests.filter { $0.path == "up-categorise" }
        #expect(categorise.count == 1)
        let body = try #require(categorise.first?.body)
        #expect(body["transaction_ids"] as? [String] == ["t1", "t2", "t3"])
        #expect(body["category_id"] as? String == "groceries")
        let reviewed = server.requests.filter { $0.path == "review_transaction" }
            .compactMap { $0.body["p_transaction_id"] as? String }
        #expect(Set(reviewed) == ["t1", "t3"])
    }

    @Test func failsEveryTransactionInABatchUpRefusesAsAWhole() async {
        let server = Server()
        server.categorise = (409, #"{"code":"up_not_connected","error":"x"}"#)
        let model = TransactionReviewViewModel(data: makeData(server))
        await model.load()

        let failed = await model.categoriseMany(["t1", "t2"], categoryID: "groceries")

        #expect(
            failed == [
                BulkFailure(id: "t1", code: "up_not_connected"),
                BulkFailure(id: "t2", code: "up_not_connected"),
            ])
        #expect(!server.requests.contains { $0.path == "review_transaction" })
    }
}
