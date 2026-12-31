import Foundation

/// Every row the Connections screen reads.
struct ConnectionsRows: Codable, Sendable, Equatable {
    var members: [Member] = []
    var calendarFeed: CalendarFeed?

    /// Members and the household's calendar-feed row, when one was generated.
    static var sources: [TableSource<ConnectionsRows>] {
        [
            .table(Member.self) { $0.members = $1 },
            .table(CalendarFeed.self) { $0.calendarFeed = $1.first },
        ]
    }

    /// The signed-in member: the `members` row whose `user_id` is `userID`.
    func member(userID: String?) -> Member? {
        members.first { $0.userId == userID }
    }
}

/// The body of `up-connect`. The token is only ever held in this value for the
/// request; it is never logged or cached.
struct UpConnectBody: Encodable, Sendable {
    let token: String
    let history: UpHistoryRange
}

/// How far back `up-connect` can sync a member's Up history, by the code it takes,
/// in the order offered.
enum UpHistoryRange: String, Encodable, CaseIterable, Sendable {
    case none
    case thisMonth = "this_month"
    case last3Months = "last_3_months"
    case thisFinancialYear = "this_financial_year"
    case lastFinancialYear = "last_financial_year"
    case allTime = "all_time"
}

/// A response whose content is not read.
struct IgnoredResponse: Decodable, Sendable {
    init(from decoder: Decoder) throws {}
}
