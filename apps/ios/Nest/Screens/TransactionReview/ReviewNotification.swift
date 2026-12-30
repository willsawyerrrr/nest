import Foundation
import UserNotifications

/// An Up category a review notification offers beside the current one.
struct SuggestedCategory: Equatable, Sendable {
    let id: String
    let name: String
}

/// The transaction a review notification asks about, and the actions it offers.
enum ReviewNotification {
    /// Marks the transaction reviewed, as the review screen's Looks right does.
    static let markReviewed = "mark-reviewed"
    /// Flags the Up category wrong, leaving the category and the transaction unreviewed.
    static let flagWrongCategory = "flag-wrong-category"
    /// The most suggested categories a notification offers.
    static let maxSuggestions = 3

    /// Sets the payload's suggested category at `index`. The category itself is
    /// left out, since action identifiers are logged.
    static func setSuggestedCategory(_ index: Int) -> String { "set-suggested-category-\(index)" }

    /// Looks right, each suggested category by name, then Wrong category.
    static func actions(suggesting categories: [SuggestedCategory] = []) -> [UNNotificationAction] {
        [
            UNNotificationAction(
                identifier: markReviewed, title: "Looks right", options: [.authenticationRequired])
        ]
            + categories.enumerated().map { index, category in
                UNNotificationAction(
                    identifier: setSuggestedCategory(index), title: category.name,
                    options: [.authenticationRequired])
            }
            + [
                UNNotificationAction(
                    identifier: flagWrongCategory, title: "Wrong category",
                    options: [.authenticationRequired, .destructive])
            ]
    }

    /// The payload's `suggestedCategories`, at most `maxSuggestions` of them,
    /// leaving out any without an id and a name.
    static func suggestedCategories(_ userInfo: [AnyHashable: Any]) -> [SuggestedCategory] {
        let entries = userInfo["suggestedCategories"] as? [[String: Any]] ?? []
        let categories = entries.compactMap { entry -> SuggestedCategory? in
            guard let id = entry["id"] as? String, !id.isEmpty,
                let name = entry["name"] as? String, !name.isEmpty
            else { return nil }
            return SuggestedCategory(id: id, name: name)
        }
        return Array(categories.prefix(maxSuggestions))
    }

    /// The payload's suggested category that `actionIdentifier` sets, if any.
    static func suggestedCategory(
        for actionIdentifier: String, _ userInfo: [AnyHashable: Any]
    ) -> SuggestedCategory? {
        suggestedCategories(userInfo).enumerated()
            .first { setSuggestedCategory($0.offset) == actionIdentifier }?.element
    }

    /// The payload's `transactionId`, lower-cased, when it is a uuid.
    static func transactionID(_ userInfo: [AnyHashable: Any]) -> String? {
        guard let id = userInfo["transactionId"] as? String, UUID(uuidString: id) != nil else {
            return nil
        }
        return id.lowercased()
    }
}

/// What the expanded review notification shows of its transaction.
struct ReviewNotificationSummary: Equatable, Sendable {
    /// `Parent › Child`, or `Uncategorised`.
    let category: String
    let reviewed: Bool
    /// Whether a member flagged the category wrong and it awaits a fix.
    let flaggedWrong: Bool
}

/// Reads a review notification's transaction over plain `SupabaseAPI` calls, so
/// the notification content extension can run it outside the app.
struct ReviewNotificationLoader: Sendable {
    var api: SupabaseAPI = .live

    /// The transaction's current Up category and review state. Throws
    /// `NestError(.notFound)` when the member cannot see the transaction.
    func summary(transactionID: String) async throws -> ReviewNotificationSummary {
        async let transactions = api.select(
            LedgerTransaction.self, filters: [.eq("id", transactionID)], limit: 1)
        async let categories = api.select(UpCategory.self)
        guard let transaction = try await transactions.first else { throw NestError(.notFound) }
        let reviewed = transaction.reviewedAt != nil
        return ReviewNotificationSummary(
            category: UpCategories.label(try await categories, transaction.externalCategory)
                ?? "Uncategorised",
            reviewed: reviewed,
            flaggedWrong: !reviewed && transaction.categoryFlaggedWrongAt != nil)
    }
}
