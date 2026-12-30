import Foundation
import Testing
import UserNotifications

@testable import Nest

@Suite struct NotificationActionsTests {
    private let candidate: [AnyHashable: Any] = [
        "url": "/gifts", "transactionId": "tx-1",
        "aps": ["category": "gift_candidate"],
    ]

    @Test func registersTheGiftCandidateCategoryWithItsTwoActions() throws {
        let category = try #require(
            NotificationActions.categories.first { $0.identifier == "gift_candidate" })
        #expect(NotificationActions.categories.count == 2)
        #expect(
            category.actions.map(\.identifier)
                == [NotificationActions.linkGift, NotificationActions.dismissGiftCandidate])
        #expect(category.actions[0].options.contains(.foreground))
        #expect(!category.actions[1].options.contains(.foreground))
        #expect(category.actions[1].options.contains(.authenticationRequired))
    }

    @Test func registersTheTransactionReviewCategoryWithLooksRightAndWrongCategory() throws {
        let category = try #require(
            NotificationActions.categories.first { $0.identifier == "transaction_review" })
        #expect(
            category.actions.map(\.identifier)
                == [ReviewNotification.markReviewed, ReviewNotification.flagWrongCategory])
        #expect(category.actions.map(\.title) == ["Looks right", "Wrong category"])
        for action in category.actions {
            #expect(!action.options.contains(.foreground))
            #expect(action.options.contains(.authenticationRequired))
        }
        #expect(category.actions[1].options.contains(.destructive))
    }

    private static let reviewID = "6f1c2a4e-1111-4222-8333-944455556666"

    private let review: [AnyHashable: Any] = [
        "url": "/transactions/review?id=\(reviewID)", "transactionId": reviewID,
        "aps": ["category": "transaction_review"],
    ]

    @Test func looksRightNamesTheTransaction() {
        #expect(
            NotificationResponse(actionIdentifier: ReviewNotification.markReviewed, userInfo: review)
                == .markReviewed(transactionID: Self.reviewID))
    }

    @Test func wrongCategoryNamesTheTransaction() {
        #expect(
            NotificationResponse(
                actionIdentifier: ReviewNotification.flagWrongCategory, userInfo: review)
                == .flagWrongCategory(transactionID: Self.reviewID))
    }

    @Test(arguments: [ReviewNotification.markReviewed, ReviewNotification.flagWrongCategory])
    func theReviewActionsNeedAUUIDTransactionID(_ action: String) {
        for id: Any in ["", "tx-1", 3] {
            #expect(
                NotificationResponse(
                    actionIdentifier: action,
                    userInfo: ["url": "/transactions/review", "transactionId": id]) == .ignore)
        }
    }

    // MARK: Suggested categories

    private func suggesting(_ categories: Any, id: String = reviewID) -> [AnyHashable: Any] {
        ["transactionId": id, "suggestedCategories": categories]
    }

    private static let suggestions = [
        ["id": "groceries", "name": "Groceries"], ["id": "takeaway", "name": "Takeaway"],
    ]

    @Test func suggestedCategoriesSitBetweenLooksRightAndWrongCategory() {
        let actions = ReviewNotification.actions(
            suggesting: ReviewNotification.suggestedCategories(suggesting(Self.suggestions)))
        #expect(actions.map(\.title) == ["Looks right", "Groceries", "Takeaway", "Wrong category"])
        #expect(Set(actions.map(\.identifier)).count == 4)
        for action in actions {
            #expect(!action.options.contains(.foreground))
            #expect(action.options.contains(.authenticationRequired))
        }
    }

    @Test func aPayloadWithoutUsableSuggestionsOffersNone() {
        #expect(ReviewNotification.suggestedCategories(review).isEmpty)
        #expect(ReviewNotification.suggestedCategories(suggesting("groceries")).isEmpty)
        #expect(
            ReviewNotification.suggestedCategories(
                suggesting([["id": "", "name": "Blank"], ["id": "groceries"]])
            ).isEmpty)
    }

    @Test func offersAtMostThreeSuggestions() {
        let many = (0..<5).map { ["id": "c\($0)", "name": "C\($0)"] }
        #expect(
            ReviewNotification.suggestedCategories(suggesting(many)).map(\.id) == ["c0", "c1", "c2"])
    }

    @Test func aSuggestedCategoryNamesTheTransactionAndCategory() {
        let action = ReviewNotification.setSuggestedCategory(1)
        #expect(
            NotificationResponse(actionIdentifier: action, userInfo: suggesting(Self.suggestions))
                == .setCategory(transactionID: Self.reviewID, categoryID: "takeaway"))
        #expect(NotificationResponse(actionIdentifier: action, userInfo: review) == .ignore)
        #expect(
            NotificationResponse(
                actionIdentifier: action, userInfo: suggesting(Self.suggestions, id: "tx-1"))
                == .ignore)
    }

    @Test func tappingAReviewNotificationOpensTheReviewScreen() {
        guard
            case .open(let destination) = NotificationResponse(
                actionIdentifier: UNNotificationDefaultActionIdentifier, userInfo: review)
        else {
            Issue.record("a tap does not open the review screen")
            return
        }
        #expect(destination.route == .transactionReview)
    }

    @Test(arguments: [UNNotificationDefaultActionIdentifier, NotificationActions.linkGift])
    func aTapAndTheLinkActionOpenThePayloadDestination(_ action: String) {
        #expect(
            NotificationResponse(actionIdentifier: action, userInfo: candidate)
                == .open(NotificationDestination(route: .gifts)))
    }

    @Test func theDismissActionNamesTheTransaction() {
        #expect(
            NotificationResponse(
                actionIdentifier: NotificationActions.dismissGiftCandidate, userInfo: candidate)
                == .dismissGiftCandidate(transactionID: "tx-1"))
    }

    @Test func theDismissActionNeedsATransactionID() {
        let infos: [[AnyHashable: Any]] = [
            ["url": "/gifts"], ["url": "/gifts", "transactionId": ""],
            ["url": "/gifts", "transactionId": 3],
        ]
        for info in infos {
            #expect(
                NotificationResponse(
                    actionIdentifier: NotificationActions.dismissGiftCandidate, userInfo: info)
                    == .ignore)
        }
    }

    @Test func ignoresDismissalAndUnknownActionsAndUnroutablePayloads() {
        #expect(
            NotificationResponse(
                actionIdentifier: UNNotificationDismissActionIdentifier, userInfo: candidate)
                == .ignore)
        #expect(NotificationResponse(actionIdentifier: "other", userInfo: candidate) == .ignore)
        #expect(
            NotificationResponse(
                actionIdentifier: UNNotificationDefaultActionIdentifier, userInfo: [:]) == .ignore)
    }

    @MainActor @Test func everyScreenShortcutOpensANativeRoute() {
        for screen in ScreenShortcut.allCases {
            guard case .native = screen.route.content() else {
                Issue.record("\(screen) is not native")
                continue
            }
        }
        #expect(Set(ScreenShortcut.allCases.map(\.route)).count == ScreenShortcut.allCases.count)
    }

    @MainActor @Test func openingAScreenShortcutHandsItsRouteToTheRouter() async throws {
        _ = NotificationRouter.shared.take()
        _ = try await OpenScreenIntent(screen: .gifts).perform()
        #expect(NotificationRouter.shared.take() == NotificationDestination(route: .gifts))
    }

    // MARK: Dismissing a candidate

    private final class Requests: @unchecked Sendable {
        private let lock = NSLock()
        private var recorded: [(method: String, path: String, body: [String: Any])] = []
        var all: [(method: String, path: String, body: [String: Any])] { lock.withLock { recorded } }
        func record(_ request: URLRequest) {
            let json = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) }
            let body = (json as? [String: Any]) ?? (json as? [[String: Any]])?.first ?? [:]
            lock.withLock {
                recorded.append((request.httpMethod ?? "GET", request.url!.path, body))
            }
        }
    }

    private func dismisser(_ requests: Requests, transactions: String) -> GiftCandidateDismisser {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("NotificationActionsTests-\(UUID().uuidString)", isDirectory: true)
        return GiftCandidateDismisser(
            data: NestData(
                api: SupabaseAPI(
                    baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a",
                    accessToken: { "t" },
                    send: { request in
                        requests.record(request)
                        let isRead = request.httpMethod == "GET"
                        return (
                            Data((isRead ? transactions : "[]").utf8),
                            HTTPURLResponse(
                                url: request.url!, statusCode: 200, httpVersion: nil,
                                headerFields: nil)!)
                    }),
                cache: RowCache(directory: directory), userID: { "u" }))
    }

    private let transaction = """
        [{"id":"tx-1","household_id":"h","account_id":"a","amount_cents":-500,\
        "category_id":null,"description":"Flowers","external_category":"gifts-and-charity",\
        "external_category_since":"2026-03-01T12:00:00+00:00","external_parent_category":null,\
        "is_categorizable":true,"transaction_type":null,"deep_link_url":null,\
        "up_message":null,"up_note":null,"performing_customer_name":null,\
        "reviewed_at":null,"reviewed_by_member_id":null,\
        "external_id":null,"kind":"expense","member_id":null,"notes":null,\
        "posted_at":"2026-03-01T12:00:00+00:00","source":"up","status":"settled",\
        "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]
        """

    @Test func dismissingWritesTheDismissalForTheTransactionsHousehold() async throws {
        let requests = Requests()
        let done = try await dismisser(requests, transactions: transaction)
            .dismiss(transactionID: "tx-1")
        #expect(done)
        let write = try #require(requests.all.last)
        #expect(write.method == "POST")
        #expect(write.path.hasSuffix("/gift_transaction_dismissal"))
        #expect(write.body["household_id"] as? String == "h")
        #expect(write.body["transaction_id"] as? String == "tx-1")
    }

    @Test func dismissingATransactionTheMemberCannotSeeWritesNothing() async throws {
        let requests = Requests()
        let done = try await dismisser(requests, transactions: "[]").dismiss(transactionID: "tx-1")
        #expect(!done)
        #expect(requests.all.allSatisfy { $0.method == "GET" })
    }

    // MARK: Review actions

    private func marker(
        _ requests: Requests, categoriseStatus: Int = 200
    ) -> TransactionReviewMarker {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("NotificationActionsTests-\(UUID().uuidString)", isDirectory: true)
        return TransactionReviewMarker(
            data: NestData(
                api: SupabaseAPI(
                    baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a",
                    accessToken: { "t" },
                    send: { request in
                        requests.record(request)
                        let categorises = request.url!.path.hasSuffix("/up-categorise")
                        return (
                            Data("{}".utf8),
                            HTTPURLResponse(
                                url: request.url!, statusCode: categorises ? categoriseStatus : 200, httpVersion: nil,
                                headerFields: nil)!)
                    }),
                cache: RowCache(directory: directory), userID: { "u" }))
    }

    @Test func looksRightMarksTheTransactionReviewedLeavingItsNote() async throws {
        let requests = Requests()
        let revision = await TransactionReviewRevision.shared.value
        try await marker(requests).markReviewed(transactionID: Self.reviewID)
        #expect(await TransactionReviewRevision.shared.value > revision)
        let write = try #require(requests.all.last)
        #expect(write.method == "POST")
        #expect(write.path.hasSuffix("/rpc/review_transaction"))
        #expect(write.body["p_transaction_id"] as? String == Self.reviewID)
        #expect(write.body["p_note"] == nil)
    }

    @Test func wrongCategoryFlagsTheTransaction() async throws {
        let requests = Requests()
        let revision = await TransactionReviewRevision.shared.value
        try await marker(requests).flagWrongCategory(transactionID: Self.reviewID)
        #expect(await TransactionReviewRevision.shared.value > revision)
        let write = try #require(requests.all.last)
        #expect(write.method == "POST")
        #expect(write.path.hasSuffix("/rpc/flag_transaction_category"))
        #expect(write.body as NSDictionary == ["p_transaction_id": Self.reviewID])
    }

    @Test func aSuggestedCategoryIsSetThenTheTransactionReviewed() async throws {
        let requests = Requests()
        let revision = await TransactionReviewRevision.shared.value
        try await marker(requests).setCategory(
            transactionID: Self.reviewID, categoryID: "takeaway")
        #expect(await TransactionReviewRevision.shared.value > revision)
        try #require(requests.all.count == 2)
        #expect(requests.all[0].path.hasSuffix("/functions/v1/up-categorise"))
        #expect(
            requests.all[0].body as NSDictionary
                == ["transaction_id": Self.reviewID, "category_id": "takeaway"])
        #expect(requests.all[1].path.hasSuffix("/rpc/review_transaction"))
        #expect(requests.all[1].body as NSDictionary == ["p_transaction_id": Self.reviewID])
    }

    @Test func aRefusedCategoryLeavesTheTransactionUnreviewed() async {
        let requests = Requests()
        await #expect(throws: NestError.self) {
            try await marker(requests, categoriseStatus: 409).setCategory(
                transactionID: Self.reviewID, categoryID: "takeaway")
        }
        #expect(requests.all.count == 1)
    }
}
