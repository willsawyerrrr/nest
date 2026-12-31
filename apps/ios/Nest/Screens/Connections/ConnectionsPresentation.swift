import Foundation

/// A status pill's label and tone.
struct ConnectionStatus: Equatable {
    enum Tone: Equatable { case positive, neutral, warning }

    let label: String
    let tone: Tone
}

/// Copy and derived values for the Connections screen, mirroring the PWA's
/// `ConnectionsScreen` and `CalendarFeedControl`.
enum ConnectionsPresentation {
    static let title = "Connections"

    /// A member's Up connection: connected, needing reconnection, or not connected.
    static func upStatus(_ member: Member) -> ConnectionStatus {
        if member.upSyncFailedAt != nil { return .init(label: "Needs reconnecting", tone: .warning) }
        if member.upConnectedAt != nil { return .init(label: "Connected", tone: .positive) }
        return .init(label: "Not connected", tone: .neutral)
    }

    static let upTitle = "Connect Up"
    static let reconnectTitle = "Your Up connection needs reconnecting"
    static let reconnectMessage = "Up rejected your personal access token. Paste a fresh one to resume syncing."
    static let upIntro =
        "Paste your Up personal access token to connect your accounts. It is stored securely and never shown again."
    static let upTokenLabel = "Up personal access token"
    static let upTokenPlaceholder = "up:yeah:…"
    static let upHistoryLabel = "How far back do you want to sync?"

    /// The history choices and their labels, in the order offered.
    static let upHistoryOptions: [(value: UpHistoryRange, label: String)] =
        UpHistoryRange.allCases.map { ($0, upHistoryLabel($0)) }

    /// A history choice's label.
    static func upHistoryLabel(_ range: UpHistoryRange) -> String {
        switch range {
        case .none: "Don’t go back"
        case .thisMonth: "This month"
        case .last3Months: "Last 3 months"
        case .thisFinancialYear: "This financial year"
        case .lastFinancialYear: "Last financial year"
        case .allTime: "All time"
        }
    }

    static func upSubmitLabel(needsReconnecting: Bool) -> String {
        needsReconnecting ? "Reconnect" : "Connect"
    }

    static let disconnectUpTitle = "Disconnect Up?"
    static let disconnectUpDescription = "Your Up accounts stop syncing."

    static let feedTitle = "Calendar feed"
    static let feedIntro =
        "Generate a private link that adds your household's money dates — expected pay, savings-goal and temporary-item targets, and the financial-year boundary — to any calendar app as a read-only subscription."
    static let feedGenerateLabel = "Generate calendar feed"
    static let feedHowTo =
        "In your calendar app, choose \"Subscribe from URL\" (Google Calendar) or \"Add calendar subscription\" (Apple Calendar) and paste this link."
    static let feedShownOnce =
        "The subscription URL is shown only once. Regenerate to get a new one — the previous link stops working."

    /// The subscription URL for `token` under `base`, over `https` and `webcal`.
    static func feedURLs(token: String, base: URL) -> (https: String, webcal: String) {
        let encoded = token.addingPercentEncoding(withAllowedCharacters: .urlUnreserved) ?? token
        let https = "\(base.absoluteString)/functions/v1/calendar-ics?token=\(encoded)"
        let webcal = https.hasPrefix("https://") ? "webcal://" + https.dropFirst("https://".count) : https
        return (https, webcal)
    }
}

private extension CharacterSet {
    /// `encodeURIComponent`'s unescaped set.
    static let urlUnreserved = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
}
