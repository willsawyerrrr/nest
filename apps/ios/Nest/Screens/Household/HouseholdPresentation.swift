import Foundation

/// The Household screen's copy and invite-code phrasing, as the PWA's `HouseholdScreen`.
enum HouseholdPresentation {
    static let title = "Household"
    static let inviteTitle = "Invite someone"
    static let signOutLabel = "Sign out"
    static let inviteCodeLabel = "Invite code:"
    static let copyLabel = "Copy"
    static let copiedLabel = "Copied"
    static let regenerateLabel = "Regenerate"
    static let revokeLabel = "Revoke"
    static let createLabel = "Create invite code"
    static let createHint =
        "Generate a single-use code to let someone join your household. It expires after 7 days."
    static let actionError = "Something went wrong. Please try again."
    static let leaveTitle = "Leave household"
    static let leaveLabel = "Leave household"
    static let leaveConfirmTitle = "Leave household?"
    static let leaveConfirmLabel = "Leave"
    static let leaveErrorTitle = "Couldn't leave the household"
    static let leaveMoves =
        "Your income, payslips, tax and super, HELP debt, deductions, equity, investments, your own accounts and their transactions, your Up and bank connections, and your allowance's items move with you into a new household of your own, where they become plain budget items."
    static let leaveSplits = "Joint income is split by each person's share."
    static let renameLabel = "Rename"
    static let renameTitle = "Rename household"
    static let renameMessage = "Every member sees the new name. Up to 100 characters."
    static let renamePlaceholder = "Household name"
    static let renameSaveLabel = "Save"
    static let renameErrorTitle = "Couldn't rename the household"
    /// The longest name a household takes, as `households_name_valid` holds it.
    static let nameLimit = 100

    /// `name` trimmed, or `nil` when it is blank or longer than `nameLimit`.
    static func validName(_ name: String) -> String? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty || trimmed.count > nameLimit ? nil : trimmed
    }

    /// The hint on the Leave card.
    static func leaveHint(_ household: String) -> String {
        "Leave \(household) and take your own money with you into a new household."
    }

    /// The confirmation's account of what moves and what stays.
    static func leaveMessage(_ household: String) -> String {
        "\(leaveMoves) The budget, breakdowns, goals, gifts, wishlist and household settings stay with \(household). Joint accounts stay too, and you take a copy of each with its transactions. \(leaveSplits)"
    }

    static func signedInAs(_ email: String) -> String { "Signed in as \(email)" }

    /// The hint under an active code, ending with how long it has left.
    static func activeHint(expiresAt: Date, now: Date) -> String {
        "Share this code with others so they can join your household. It works once and then expires. \(expiryLabel(expiresAt: expiresAt, now: now))."
    }

    /// When an active invite code lapses, e.g. "Expires in 3 days".
    static func expiryLabel(expiresAt: Date, now: Date) -> String {
        let days = Int((expiresAt.timeIntervalSince(now) / 86_400).rounded(.up))
        return days <= 1 ? "Expires within a day" : "Expires in \(days) days"
    }

    /// The household's invite code while it has not expired, with its expiry.
    static func activeInvite(_ household: Household, now: Date) -> (code: String, expiresAt: Date)? {
        guard let code = household.inviteCode, let raw = household.inviteCodeExpiresAt,
            let expiresAt = date(from: raw), expiresAt > now
        else { return nil }
        return (code, expiresAt)
    }

    /// Parses a Postgres `timestamptz`, with or without fractional seconds.
    static func date(from raw: String) -> Date? {
        let plain = ISO8601DateFormatter()
        if let date = plain.date(from: raw) { return date }
        let trimmed = raw.replacingOccurrences(
            of: #"\.\d+"#, with: "", options: .regularExpression)
        return plain.date(from: trimmed)
    }
}
