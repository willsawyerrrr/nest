import Foundation

/// Every row the Connections screen reads.
struct ConnectionsRows: Codable, Sendable, Equatable {
    var members: [Member] = []
    var openfeedConnections: [OpenfeedConnection] = []
    var calendarFeed: CalendarFeed?

    /// Members, the household's openfeed connections, and its calendar-feed row, when one
    /// was generated.
    static var sources: [TableSource<ConnectionsRows>] {
        [
            .table(Member.self) { $0.members = $1 },
            .table(OpenfeedConnection.self) { $0.openfeedConnections = $1 },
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

/// The body of `openfeed-connect`, whose platform sets where openfeed returns.
struct OpenfeedConnectBody: Encodable, Sendable {
    let platform = "native"
}

/// The response of `openfeed-connect`: openfeed's sign-in page.
struct OpenfeedLink: Decodable, Sendable {
    let url: URL
}

/// The response of `openfeed-connect-complete`. `url` is openfeed's consent page, sent
/// with `consent_required`.
struct OpenfeedCompletion: Decodable, Sendable {
    enum Status: String, Decodable, Sendable {
        case connected
        case consentRequired = "consent_required"
        case declined
    }

    let status: Status
    let url: URL?
}

/// The response of `openfeed-disconnect`: whether openfeed ended the consent too.
struct OpenfeedDisconnection: Decodable, Sendable {
    let revoked: Bool
}

/// A response whose content is not read.
struct IgnoredResponse: Decodable, Sendable {
    init(from decoder: Decoder) throws {}
}
