import Foundation

/// A status pill's label and tone.
struct ConnectionStatus: Equatable {
    enum Tone: Equatable { case positive, neutral, warning }

    let label: String
    let tone: Tone
}

/// Where a completed (or abandoned) Redbark Link Session round-trip landed.
enum RedbarkCompleteResult: Equatable {
    case connected
    case pending
    case failed(code: String?)
}

/// Where an attempt to connect through openfeed, or a disconnection, ended.
enum OpenfeedResult: Equatable {
    case connected
    case declined
    case failed(code: String?)
    /// Disconnected in Nest while the consent stands at openfeed.
    case consentRemains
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

    /// A Redbark connection's status pill: `active` is green, anything else grey.
    static func bankStatus(_ connection: RedbarkConnection) -> ConnectionStatus {
        .init(label: connection.status, tone: connection.status == "active" ? .positive : .neutral)
    }

    /// The institution's name, or fixed fallback copy.
    static func institution(_ connection: RedbarkConnection) -> String {
        connection.institutionName ?? "Unknown institution"
    }

    /// The name of the member `id`, or `Unknown`.
    static func memberName(_ members: [Member], id: String) -> String {
        members.first { $0.id == id }?.name ?? "Unknown"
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

    static let bankTitle = "Connect a bank"
    static let bankIntro =
        "Connect a bank account via Redbark to fund budget items and pay splits, or link it as a savings goal's saver. You'll be sent to a hosted consent screen to authorise access."
    static let disconnectBankTitle = "Disconnect bank?"
    static let disconnectBankDescription = "Its accounts stop syncing."
    static let connectBankFailureTitle = "Couldn’t connect a bank"

    /// Our own copy for a failed Redbark call, keyed on the edge function's stable error code.
    static func failureMessage(code: String?) -> String {
        code == "bank_connections_unavailable"
            ? "Bank connections are unavailable right now. Try again later."
            : "Redbark is unavailable right now. Try again shortly."
    }

    /// The banner title and message for a resolved Redbark round-trip.
    static func banner(for result: RedbarkCompleteResult) -> (title: String, message: String) {
        switch result {
        case .connected:
            ("Bank connected", "Syncing its accounts now.")
        case .failed(let code):
            ("Connection failed", failureMessage(code: code))
        case .pending:
            (
                "Still connecting",
                "The connection hasn’t finished yet. Check back shortly, or try connecting again."
            )
        }
    }

    static let openfeedTitle = "Connect a bank with openfeed"
    static let openfeedIntro =
        "Choose accounts from your banks to share with Nest through openfeed. Nest collects each account’s name, type and balance every hour, to show your balances and fund budget items, pay splits and savings goals. It never sees your banking password, and doesn’t collect your transactions."
    static let openfeedDashboardURL = URL(string: "https://app.openfeed.au")!
    static let openfeedDashboardLabel = "Open openfeed"
    static let disconnectOpenfeedTitle = "Disconnect openfeed?"
    static let disconnectOpenfeedDescription =
        "Nest stops collecting from every bank you shared and deletes their balances. Accounts your plan uses stay by name."

    /// A member's openfeed connection: sharing, held up on Nest's side, or ended.
    static func openfeedStatus(_ connection: OpenfeedConnection) -> ConnectionStatus {
        switch connection.status {
        case "active": .init(label: "Connected", tone: .positive)
        case "paused": .init(label: "Updates paused", tone: .neutral)
        default: .init(label: "Needs reconnecting", tone: .warning)
        }
    }

    /// The button's label for the member's own `connection`.
    static func openfeedActionLabel(_ connection: OpenfeedConnection?) -> String {
        switch connection?.status {
        case nil: "Connect with openfeed"
        case "needs_reconnect": "Reconnect"
        default: "Change shared accounts"
        }
    }

    /// The banks a connection shares, or fallback copy before its first sync.
    static func openfeedBanks(_ connection: OpenfeedConnection) -> String {
        connection.institutionNames.isEmpty
            ? "No accounts yet" : connection.institutionNames.joined(separator: ", ")
    }

    /// What the member should know about their own connection, if anything.
    static func openfeedNotice(_ connection: OpenfeedConnection) -> (title: String, message: String)? {
        switch connection.status {
        case "active" where connection.balancesUnavailable == 1:
            ("1 balance not updated", "Your bank didn’t share it in the last update. Nest tries again every hour.")
        case "active" where connection.balancesUnavailable > 1:
            (
                "\(connection.balancesUnavailable) balances not updated",
                "Your bank didn’t share them in the last update. Nest tries again every hour."
            )
        case "active": nil
        case "paused":
            (
                "Bank updates are paused",
                "Your balances may be out of date. Updates resume on their own, so there’s nothing for you to do."
            )
        default:
            (
                "Your bank connection needs reconnecting",
                "Nest can’t collect from your banks. Reconnect to resume updates."
            )
        }
    }

    /// Our own copy for a failed openfeed step, keyed on the edge function's stable error code.
    static func openfeedFailureMessage(code: String?) -> String {
        switch code {
        case "bank_connections_unavailable":
            "Bank connections are unavailable right now. Try again later."
        case "connection_expired": "That connection attempt has expired. Connect your bank again."
        case "connection_failed": "Your bank wasn’t connected. Try again."
        default: "openfeed is unavailable right now. Try again shortly."
        }
    }

    /// The banner title and message for `result`.
    static func openfeedBanner(for result: OpenfeedResult) -> (title: String, message: String) {
        switch result {
        case .connected: ("Bank connected", "Your accounts appear once their first update finishes.")
        case .declined: ("No bank connected", "You didn’t share any accounts, so nothing was collected.")
        case .failed(let code): ("Something went wrong", openfeedFailureMessage(code: code))
        case .consentRemains:
            (
                "Disconnected from Nest",
                "Nest has stopped collecting. To end your consent as well, remove Nest in openfeed."
            )
        }
    }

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
