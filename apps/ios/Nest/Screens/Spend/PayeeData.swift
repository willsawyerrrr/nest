import Foundation

/// A transaction's payee: its description as Up shows it, compared trimmed and
/// ignoring case, as a rule's "Payee is" condition compares it.
enum Payee {
    /// The payee `description` names, trimmed; nil for an unnamed transaction.
    static func name(_ description: String) -> String? {
        let trimmed = description.trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty ? nil : trimmed
    }

    /// The key payees group and compare by.
    static func key(_ description: String) -> String? { name(description)?.lowercased() }

    /// The conditions of a rule catching exactly `payee`.
    static func conditions(_ payee: String) -> SpendRuleConditions {
        SpendRuleConditions(descriptionPattern: payee, descriptionMatch: .equals)
    }
}

/// One row of `payee_spend`: a payee's spend toward one target, for one reason.
struct PayeeSpendRow: Codable, Equatable, Sendable {
    static let function = SpendReads.payees

    let payee: String
    let description: String
    let targetKind: SpendTargetKind
    let budgetLineId: String?
    let allowanceMemberId: String?
    let reason: SpendResolutionReason
    let spentCents: Int
    let transactionCount: Int

    enum CodingKeys: String, CodingKey {
        case payee, description, reason
        case targetKind = "target_kind"
        case budgetLineId = "budget_line_id"
        case allowanceMemberId = "allowance_member_id"
        case spentCents = "spent_cents"
        case transactionCount = "transaction_count"
    }

    var target: SpendTarget? {
        SpendTarget(kind: targetKind, budgetLineId: budgetLineId, allowanceMemberId: allowanceMemberId)
    }
}

/// One row of `payee_spend_choices`: how many of a payee's transactions members sent to one target.
struct PayeeChoiceRow: Codable, Equatable, Sendable {
    static let function = SpendReads.payeeChoices

    let payee: String
    let targetKind: SpendTargetKind
    let budgetLineId: String?
    let allowanceMemberId: String?
    let choiceCount: Int

    enum CodingKeys: String, CodingKey {
        case payee
        case targetKind = "target_kind"
        case budgetLineId = "budget_line_id"
        case allowanceMemberId = "allowance_member_id"
        case choiceCount = "choice_count"
    }

    var target: SpendTarget? {
        SpendTarget(kind: targetKind, budgetLineId: budgetLineId, allowanceMemberId: allowanceMemberId)
    }
}

/// What a payee's history prompts on a transaction.
enum PayeePrompt: Equatable, Sendable {
    /// No rule catches the payee and no member has placed it before.
    case newPayee(payee: String)
    /// Members sent every choice for the payee to `target`, `count` times, and no rule catches it.
    case suggestRule(payee: String, target: SpendTarget, name: String, count: Int)
}

/// A suggested rule: members keep sending a payee to one target.
struct RuleSuggestion: Equatable, Sendable {
    let target: SpendTarget
    let name: String
    let count: Int
}

/// The member choices made per payee, the live rules and the suggestions set
/// aside, from which a transaction's payee prompt is worked out.
struct PayeeHistory: Equatable, Sendable {
    var choices: [PayeeChoiceRow] = []
    var rules: [CurrentSpendRule] = []
    var dismissed: Set<String> = []

    /// How many consistent choices for a payee suggest making it a rule.
    static let suggestAfter = 3

    /// The prompt `transaction` raises, resolved for `reason`, or nil: a payee no
    /// rule catches that no member has placed before is new (while it still
    /// counts automatically), and one members sent to a single target at least
    /// `suggestAfter` times suggests a rule, unless set aside or that target is
    /// not live `today`.
    func prompt(
        for transaction: LedgerTransaction, reason: SpendResolutionReason, targets: SpendTargets, today: String
    ) -> PayeePrompt? {
        guard let payee = Payee.name(transaction.description),
            !rules.contains(where: { SpendRuleConditions($0).matches(transaction) })
        else { return nil }
        let key = payee.lowercased()
        if !choices.contains(where: { $0.payee == key }) {
            return reason == .default || reason == .suggestion ? .newPayee(payee: payee) : nil
        }
        return suggestion(forKey: key, targets: targets, today: today).map {
            .suggestRule(payee: payee, target: $0.target, name: $0.name, count: $0.count)
        }
    }

    /// The rule members' choices suggest for the payee `key`, or nil.
    func suggestion(forKey key: String, targets: SpendTargets, today: String) -> RuleSuggestion? {
        let mine = choices.filter { $0.payee == key }
        guard let target = mine.first?.target, mine.allSatisfy({ $0.target == target }) else { return nil }
        let count = mine.reduce(0) { $0 + $1.choiceCount }
        guard count >= Self.suggestAfter, !dismissed.contains(Self.dismissalKey(key, target)) else { return nil }
        if let id = target.budgetLineId,
            targets.lines.first(where: { $0.id == id })?.isActive(on: today) != true
        {
            return nil
        }
        return RuleSuggestion(target: target, name: targets.name(target), count: count)
    }

    /// How a set-aside suggestion is remembered: the payee key and its target.
    static func dismissalKey(_ key: String, _ target: SpendTarget) -> String {
        "\(key)|\(target.kind.rawValue):\(target.budgetLineId ?? target.allowanceMemberId ?? "")"
    }
}

/// The rule suggestions set aside on this device, kept in `UserDefaults`.
final class RuleSuggestionDismissals: @unchecked Sendable {
    static let standard = RuleSuggestionDismissals()
    private static let key = "dismissedRuleSuggestions"
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    var all: Set<String> { Set(defaults.stringArray(forKey: Self.key) ?? []) }

    /// Sets aside the suggestion to send the payee `payee` to `target`.
    func dismiss(payee: String, target: SpendTarget) {
        guard let key = Payee.key(payee) else { return }
        defaults.set(Array(all.union([PayeeHistory.dismissalKey(key, target)])).sorted(), forKey: Self.key)
    }
}

/// What a member does from a Counts toward picker.
enum SpendChoiceAction: Equatable, Sendable {
    /// Sends the transaction to the target as their choice; nil returns it to automatic.
    case choose(SpendTarget?)
    /// Makes a rule sending `payee` to `target`, from now or local day `applyFrom`.
    case makeRule(payee: String, target: SpendTarget, applyFrom: String?)
    /// Sets aside the suggestion to send `payee` to `target`.
    case dismissSuggestion(payee: String, target: SpendTarget)
}

extension NestData {
    /// The member choices made for `transactions`' payees and the live rules,
    /// read fresh, with `dismissals`' suggestions set aside; nil when either read fails.
    func payeeHistory(
        for transactions: [LedgerTransaction], dismissals: RuleSuggestionDismissals
    ) async -> PayeeHistory? {
        let payees = Array(Set(transactions.compactMap { Payee.key($0.description) })).sorted()
        guard !payees.isEmpty else { return PayeeHistory() }
        do {
            var history = PayeeHistory(dismissed: dismissals.all)
            for try await snapshot in rpcRows(
                PayeeChoiceRow.function, params: ["p_payees": payees], as: PayeeChoiceRow.self, cached: false)
            {
                history.choices = snapshot.rows
            }
            for try await snapshot in rows(
                CurrentSpendRule.self, order: SpendRulesRows.rulesOrder, cached: false)
            {
                history.rules = snapshot.rows
            }
            return history
        } catch {
            return nil
        }
    }

    /// Makes a rule sending exactly `payee` to `target`, at the end of the
    /// household's order, from now or local day `applyFrom`.
    func createPayeeRule(_ payee: String, target: SpendTarget, applyFrom: String?) async throws {
        try await call(
            "create_spend_rule",
            params: SpendRuleParams(target: target, conditions: Payee.conditions(payee), applyFrom: applyFrom),
            invalidating: SpendReads.ruleWrites)
    }

    /// Carries out `action` on the transaction `transactionID`. Returns the
    /// failure's fixed copy, or nil once it lands.
    func perform(
        _ action: SpendChoiceAction, transactionID: String, dismissals: RuleSuggestionDismissals
    ) async -> String? {
        switch action {
        case .choose(let target):
            do {
                try await setSpendTarget(transactionID, to: target)
            } catch {
                return CountsToward.failure(error)
            }
        case .makeRule(let payee, let target, let applyFrom):
            do {
                try await createPayeeRule(payee, target: target, applyFrom: applyFrom)
            } catch {
                return SpendRuleCopy.failure(error)
            }
        case .dismissSuggestion(let payee, let target):
            dismissals.dismiss(payee: payee, target: target)
        }
        return nil
    }
}
