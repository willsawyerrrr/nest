import Foundation

/// Where a transaction's spend counts: a budget item, a member's allowance, or Not budgeted.
enum SpendTarget: Hashable, Sendable {
    case budgetLine(String)
    case allowance(String)
    case notBudgeted

    init?(kind: SpendTargetKind, budgetLineId: String?, allowanceMemberId: String?) {
        switch kind {
        case .budgetLine:
            guard let budgetLineId else { return nil }
            self = .budgetLine(budgetLineId)
        case .allowance:
            guard let allowanceMemberId else { return nil }
            self = .allowance(allowanceMemberId)
        case .notBudgeted: self = .notBudgeted
        }
    }

    var kind: SpendTargetKind {
        switch self {
        case .budgetLine: .budgetLine
        case .allowance: .allowance
        case .notBudgeted: .notBudgeted
        }
    }

    var budgetLineId: String? {
        if case .budgetLine(let id) = self { id } else { nil }
    }

    var allowanceMemberId: String? {
        if case .allowance(let id) = self { id } else { nil }
    }
}

/// The spend reads every write that can move spend invalidates.
enum SpendReads {
    static let byTarget = "actual_spend_by_target"
    static let resolution = "spend_resolution"
    static let payees = "payee_spend"
    static let payeeChoices = "payee_spend_choices"
    static let functions: Set<String> = [byTarget, resolution, payees, payeeChoices]
    /// What every rule write invalidates.
    static let ruleWrites: Set<String> = functions.union([
        CurrentSpendRule.table, "spend_rule", "spend_rule_version",
    ])
    /// What every budget item write invalidates: an item's details are its
    /// implicit rule, so a write can move spend and counted spend.
    static let lineWrites: Set<String> = functions.union([
        ItemSpendRule.table, BudgetRows.countedSpendFunction,
    ])
}

/// One row of `actual_spend_by_target`: a target's spend of one status over a period.
struct TargetSpendRow: Codable, Equatable, Sendable {
    let targetKind: SpendTargetKind
    let budgetLineId: String?
    let allowanceMemberId: String?
    let status: String
    let spentCents: Int64
    let transactionCount: Int

    enum CodingKeys: String, CodingKey {
        case targetKind = "target_kind"
        case budgetLineId = "budget_line_id"
        case allowanceMemberId = "allowance_member_id"
        case status
        case spentCents = "spent_cents"
        case transactionCount = "transaction_count"
    }
}

/// The arguments of `actual_spend_by_target`: local dates, inclusive.
struct SpendRangeParams: Encodable, Equatable, Sendable {
    let start: String
    let end: String

    init(_ period: SpendPeriod) {
        start = period.periodStart
        end = period.periodEnd
    }

    enum CodingKeys: String, CodingKey {
        case start = "p_start"
        case end = "p_end"
    }
}

/// Spend split into settled and pending.
struct SpendTotals: Equatable, Sendable {
    var settledCents: Int64 = 0
    var pendingCents: Int64 = 0

    var totalCents: Int64 { settledCents + pendingCents }

    static func + (lhs: SpendTotals, rhs: SpendTotals) -> SpendTotals {
        SpendTotals(
            settledCents: lhs.settledCents + rhs.settledCents,
            pendingCents: lhs.pendingCents + rhs.pendingCents)
    }
}

/// A period's spend per target.
struct TargetSpend: Equatable, Sendable {
    private(set) var totals: [SpendTarget: SpendTotals] = [:]

    init(rows: [TargetSpendRow]) {
        for row in rows {
            guard
                let target = SpendTarget(
                    kind: row.targetKind, budgetLineId: row.budgetLineId,
                    allowanceMemberId: row.allowanceMemberId)
            else { continue }
            if row.status == "pending" {
                totals[target, default: SpendTotals()].pendingCents += row.spentCents
            } else {
                totals[target, default: SpendTotals()].settledCents += row.spentCents
            }
        }
    }

    subscript(target: SpendTarget) -> SpendTotals { totals[target] ?? SpendTotals() }
}

/// One row of `spend_resolution`: where one transaction (or one part of it) counts, and why.
struct SpendResolutionRow: Codable, Equatable, Sendable {
    static let function = SpendReads.resolution

    let transactionId: String
    let postedAt: String
    let status: String
    let targetKind: SpendTargetKind
    let budgetLineId: String?
    let allowanceMemberId: String?
    let amountCents: Int64
    let reason: SpendResolutionReason
    let ruleId: String?
    let ruleVersion: Int?

    enum CodingKeys: String, CodingKey {
        case transactionId = "transaction_id"
        case postedAt = "posted_at"
        case status
        case targetKind = "target_kind"
        case budgetLineId = "budget_line_id"
        case allowanceMemberId = "allowance_member_id"
        case amountCents = "amount_cents"
        case reason
        case ruleId = "rule_id"
        case ruleVersion = "rule_version"
    }

    var target: SpendTarget? {
        SpendTarget(kind: targetKind, budgetLineId: budgetLineId, allowanceMemberId: allowanceMemberId)
    }
}

/// The arguments of `spend_resolution`; nil leaves that bound open.
struct SpendResolutionParams: Encodable, Equatable, Sendable {
    var start: String?
    var end: String?
    var transactionIds: [String]?

    enum CodingKeys: String, CodingKey {
        case start = "p_start"
        case end = "p_end"
        case transactionIds = "p_transaction_ids"
    }
}

extension NestData {
    /// Where each of `transactionIDs` counts, read fresh: a review elsewhere can move it.
    func spendResolutions(_ transactionIDs: [String]) async throws -> [SpendResolutionRow] {
        guard !transactionIDs.isEmpty else { return [] }
        var rows: [SpendResolutionRow] = []
        for try await snapshot in rpcRows(
            SpendResolutionRow.function,
            params: SpendResolutionParams(transactionIds: transactionIDs),
            as: SpendResolutionRow.self, cached: false)
        {
            rows = snapshot.rows
        }
        return rows
    }

    /// Sends the whole of a transaction to `target` as the member's choice, or
    /// with nil clears the choice back to rules and the default.
    func setSpendTarget(_ transactionID: String, to target: SpendTarget?) async throws {
        if let target {
            try await call(
                "set_transaction_spend_target",
                params: SetSpendTargetParams(transactionID: transactionID, target: target),
                invalidating: SpendReads.functions)
        } else {
            try await call(
                "clear_transaction_spend_target",
                params: ["p_transaction_id": transactionID], invalidating: SpendReads.functions)
        }
    }
}

private struct SetSpendTargetParams: Encodable, Sendable {
    let transactionID: String
    let target: SpendTarget

    enum CodingKeys: String, CodingKey {
        case transactionID = "p_transaction_id"
        case kind = "p_target_kind"
        case budgetLineID = "p_budget_line_id"
        case allowanceMemberID = "p_allowance_member_id"
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(transactionID, forKey: .transactionID)
        try c.encode(target.kind, forKey: .kind)
        try c.encodeIfPresent(target.budgetLineId, forKey: .budgetLineID)
        try c.encodeIfPresent(target.allowanceMemberId, forKey: .allowanceMemberID)
    }
}
