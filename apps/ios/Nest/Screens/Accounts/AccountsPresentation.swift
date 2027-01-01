import Foundation

extension AccountType {
    /// The human label, as the PWA's `accountTypeLabel`; `transaction` is Up's Spending account.
    var label: String {
        switch self {
        case .transaction: "Spending"
        case .savings: "Savings"
        case .offset: "Offset"
        case .credit: "Credit"
        case .homeLoan: "Home loan"
        case .other: "Other"
        }
    }

    /// Display order, as the PWA's `ACCOUNT_TYPE_ORDER`: everyday money, then debts, then the rest.
    static let displayOrder: [AccountType] = [.transaction, .savings, .offset, .credit, .homeLoan, .other]
}

extension AccountWithBalance {
    /// Where the account comes from, as the PWA's `accountSourceLabel`: its bank, or
    /// `Manual` for one entered by hand.
    var sourceLabel: String? {
        switch source {
        case .up: "Up"
        case .openfeed: institutionName ?? "Bank"
        case .manual: "Manual"
        case nil: nil
        }
    }
}

/// What renaming an account starts from, and what an entry saves.
struct AccountNaming: Equatable, Sendable {
    /// The longest name an account takes, in Unicode scalars, as Postgres counts characters.
    static let nameLimit = 60

    let current: String
    /// The bank's name, which a blank entry restores.
    let bankName: String

    var description: String {
        "Shown everywhere in Nest. Leave blank to use the bank's name, \(bankName)."
    }

    /// The name `entry` saves: trimmed, or the bank's name when it is blank.
    func name(from entry: String) -> String {
        let trimmed = entry.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || trimmed == bankName { return bankName }
        return Self.limited(trimmed)
    }

    /// `entry` cut to `nameLimit`, never through the middle of an emoji.
    static func limited(_ entry: String) -> String {
        var kept = entry
        while kept.unicodeScalars.count > nameLimit { kept.removeLast() }
        return kept
    }
}

/// One account as listed.
struct AccountListRow: Equatable, Identifiable, Sendable {
    let id: String
    /// The name without its leading emoji.
    let label: String
    /// The Up icon, when the name carries one.
    let emoji: String?
    /// The owner's name, or `Joint`.
    let owner: String
    /// The bank the account comes from, or `Manual`.
    let source: String
    let balanceCents: Int
    let isDeleted: Bool
    let isExcluded: Bool
    /// Set when the signed-in member may rename the account.
    var rename: AccountNaming?
}

/// A run of accounts of one type, with the sum of their balances.
struct AccountTypeGroup: Equatable, Identifiable, Sendable {
    let type: AccountType
    let rows: [AccountListRow]
    let totalCents: Int

    var id: AccountType { type }
    var label: String { type.label }
}

/// Pure presentation of the Accounts screen, mirroring the PWA's `AccountsScreen`.
struct AccountsPresentation: Equatable, Sendable {
    static let title = "Accounts"
    static let intro =
        "Every account you can see, with its owner and balance. You can rename your own openfeed accounts. Choose which count toward net worth on the Net worth tab."
    static let emptyMessage = "No accounts yet. Connect a bank on the Connections tab."
    static let renameField = "Name"
    static let renameError = "Could not rename this account. Please try again."

    /// The accounts grouped by type in display order, keeping name order within a
    /// group and omitting empty types; each total counts every balance in it.
    let groups: [AccountTypeGroup]

    /// The rows as the member signed in as `userID` sees them, who may rename
    /// the openfeed accounts they own.
    init(rows: AccountsRows, userID: String? = nil) {
        let currentMemberID = rows.members.first { $0.userId == userID }?.id
        let listed = rows.accounts.compactMap { account -> (AccountType, AccountListRow)? in
            guard let id = account.id, let name = account.name, let type = account.type,
                let source = account.source, let sourceLabel = account.sourceLabel
            else { return nil }
            let owner = account.ownerMemberId.map { id in
                rows.members.first { $0.id == id }?.name ?? "Unknown"
            }
            let isOwn = account.ownerMemberId != nil && account.ownerMemberId == currentMemberID
            let rename =
                isOwn && source == .openfeed
                ? account.sourceName.map { AccountNaming(current: name, bankName: $0) } : nil
            return (
                type,
                AccountListRow(
                    id: id, label: accountLabel(name), emoji: SplitsPresentation.emoji(of: name),
                    owner: owner ?? "Joint", source: sourceLabel,
                    balanceCents: account.balanceCents ?? 0,
                    isDeleted: account.deletedFromSourceAt != nil,
                    isExcluded: account.excludeFromNetWorth ?? false,
                    rename: rename))
        }
        groups = AccountType.displayOrder.compactMap { type in
            let inType = listed.filter { $0.0 == type }.map(\.1)
            guard !inType.isEmpty else { return nil }
            return AccountTypeGroup(
                type: type, rows: inType, totalCents: inType.reduce(0) { $0 + $1.balanceCents })
        }
    }
}
