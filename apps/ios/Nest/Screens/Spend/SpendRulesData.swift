import Foundation

/// A rule's ANDed conditions, as `spend_rule_version` stores them; nil leaves
/// one unset.
struct SpendRuleConditions: Equatable, Sendable {
    var descriptionPattern: String?
    var descriptionMatch: SpendRuleTextMatch?
    var upCategoryIds: [String]?
    var accountIds: [String]?
    var amountCents: Int?
    var amountMinCents: Int?
    var amountMaxCents: Int?
    var textPattern: String?

    init(
        descriptionPattern: String? = nil, descriptionMatch: SpendRuleTextMatch? = nil,
        upCategoryIds: [String]? = nil, accountIds: [String]? = nil, amountCents: Int? = nil,
        amountMinCents: Int? = nil, amountMaxCents: Int? = nil, textPattern: String? = nil
    ) {
        self.descriptionPattern = descriptionPattern
        self.descriptionMatch = descriptionMatch
        self.upCategoryIds = upCategoryIds
        self.accountIds = accountIds
        self.amountCents = amountCents
        self.amountMinCents = amountMinCents
        self.amountMaxCents = amountMaxCents
        self.textPattern = textPattern
    }

    init(_ rule: CurrentSpendRule) {
        self.init(
            descriptionPattern: rule.descriptionPattern, descriptionMatch: rule.descriptionMatch,
            upCategoryIds: rule.upCategoryIds, accountIds: rule.accountIds,
            amountCents: rule.amountCents, amountMinCents: rule.amountMinCents,
            amountMaxCents: rule.amountMaxCents, textPattern: rule.textPattern)
    }

    /// Whether `transaction` meets every condition set, as `spend_resolution`
    /// tests it: text ignoring case, amounts against the absolute amount, and
    /// accounts against the saver Up covered it from, else its own account.
    func matches(_ transaction: LedgerTransaction) -> Bool {
        let amount = abs(transaction.amountCents)
        if let descriptionPattern {
            let description = transaction.description.lowercased()
            let pattern = descriptionPattern.lowercased()
            let hit =
                descriptionMatch == .equals
                ? description.trimmingCharacters(in: .whitespaces) == pattern
                : description.contains(pattern)
            if !hit { return false }
        }
        if let upCategoryIds, !upCategoryIds.contains(transaction.externalCategory ?? "") {
            return false
        }
        if let accountIds,
            !accountIds.contains(transaction.coveredFromAccountId ?? transaction.accountId)
        {
            return false
        }
        if let amountCents, amount != amountCents { return false }
        if let amountMinCents, amount < amountMinCents { return false }
        if let amountMaxCents, amount > amountMaxCents { return false }
        if let textPattern {
            let pattern = textPattern.lowercased()
            let texts = [transaction.upMessage, transaction.upNote, transaction.notes]
            if !texts.contains(where: { $0?.lowercased().contains(pattern) == true }) { return false }
        }
        return true
    }
}

extension ItemSpendRule {
    /// The rule's conditions, as an explicit rule states them.
    var conditions: SpendRuleConditions {
        SpendRuleConditions(
            descriptionPattern: descriptionPattern, descriptionMatch: .contains,
            accountIds: accountId.map { [$0] }, amountMinCents: amountMinCents, amountMaxCents: amountMaxCents)
    }
}

/// The rule form's fields as typed.
struct SpendRuleDraft: Equatable, Sendable {
    enum AmountMode: Hashable, Sendable { case any, equals, range }

    var payee = ""
    var payeeMatch: SpendRuleTextMatch = .contains
    var categoryIDs: Set<String> = []
    var accountIDs: Set<String> = []
    var amountMode: AmountMode = .any
    var amount = ""
    var minimum = ""
    var maximum = ""
    var text = ""
    /// The local day an "Also apply to earlier transactions" change applies from; nil applies from now.
    var applyFrom: String?

    init() {}

    init(_ rule: CurrentSpendRule) {
        payee = rule.descriptionPattern ?? ""
        payeeMatch = rule.descriptionMatch ?? .contains
        categoryIDs = Set(rule.upCategoryIds ?? [])
        accountIDs = Set(rule.accountIds ?? [])
        if let cents = rule.amountCents {
            amountMode = .equals
            amount = Self.dollars(cents)
        } else if rule.amountMinCents != nil || rule.amountMaxCents != nil {
            amountMode = .range
            minimum = rule.amountMinCents.map(Self.dollars) ?? ""
            maximum = rule.amountMaxCents.map(Self.dollars) ?? ""
        }
        text = rule.textPattern ?? ""
    }

    private static func dollars(_ cents: Int) -> String {
        String(format: "%d.%02d", cents / 100, cents % 100)
    }

    /// Why the amount typed cannot be saved, or nil when it can.
    var amountProblem: String? {
        if case .failure(let problem) = amounts { problem.message } else { nil }
    }

    /// The conditions the draft sets; nil until it sets a valid one.
    var conditions: SpendRuleConditions? {
        guard case .success(let amounts) = amounts else { return nil }
        let payee = payee.trimmingCharacters(in: .whitespacesAndNewlines)
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let conditions = SpendRuleConditions(
            descriptionPattern: payee.isEmpty ? nil : payee,
            descriptionMatch: payee.isEmpty ? nil : payeeMatch,
            upCategoryIds: categoryIDs.isEmpty ? nil : categoryIDs.sorted(),
            accountIds: accountIDs.isEmpty ? nil : accountIDs.sorted(),
            amountCents: amounts.exact, amountMinCents: amounts.min, amountMaxCents: amounts.max,
            textPattern: text.isEmpty ? nil : text)
        return conditions == SpendRuleConditions() ? nil : conditions
    }

    private struct Amounts { var exact: Int?, min: Int?, max: Int? }

    private var amounts: Result<Amounts, AmountProblem> {
        func cents(_ text: String) -> Result<Int?, AmountProblem> {
            let trimmed = text.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty { return .success(nil) }
            guard let cents = PlanningPresentation.parseCents(trimmed), cents > 0 else {
                return .failure(AmountProblem(SpendRuleCopy.amountInvalid))
            }
            return .success(cents)
        }
        switch amountMode {
        case .any: return .success(Amounts())
        case .equals:
            return cents(amount).flatMap { exact in
                exact == nil
                    ? .failure(AmountProblem(SpendRuleCopy.amountInvalid)) : .success(Amounts(exact: exact))
            }
        case .range:
            return cents(minimum).flatMap { min in
                cents(maximum).flatMap { max in
                    if min == nil && max == nil { return .failure(AmountProblem(SpendRuleCopy.amountInvalid)) }
                    if let min, let max, min > max { return .failure(AmountProblem(SpendRuleCopy.rangeReversed)) }
                    return .success(Amounts(min: min, max: max))
                }
            }
        }
    }
}

private struct AmountProblem: Error, Equatable {
    let message: String
    init(_ message: String) { self.message = message }
}

/// The spend rule copy, including each stable refusal's fixed message.
enum SpendRuleCopy {
    static let conditionRequired = "Set at least one condition."
    static let amountInvalid = "Enter an amount greater than $0."
    static let rangeReversed = "The lowest amount must not be more than the highest."
    static let backdateLabel = "Also apply to earlier transactions"
    static let backdateDescription =
        "Re-checks everything paid from that day on. Otherwise the change applies to transactions from now."
    static let saveFailed = "Could not save this rule. Please try again."
    static let moveFailed = "Could not reorder the rules. Please try again."
    static let orderTitle = "Rule order"
    static let orderIntro =
        "Every rule, in the order they’re tried: the first match wins, and a choice made on a transaction beats every rule. A change applies to transactions from now."
    static let putAheadLabel = "Put this rule ahead of them"
    static let putAheadDescription = "From now. Earlier transactions keep where they counted."
    static let itemDetailsReason = "Matches the item’s details"
    static let itemRuleTitle = "From the item’s details"
    static let householdRulesTitle = "The household’s rules"
    static let itemRuleFooter =
        "Built from this item’s name, amount and funding account, so there’s no need to add it as a rule. The household’s rules below win where both match."

    /// What a failed rule write says: the fixed copy for a refusal, else `fallback`.
    static func failure(_ error: Error, fallback: String = saveFailed) -> String {
        switch (error as? NestError)?.refusal {
        case "spend_rule_condition_required": conditionRequired
        case "spend_rule_amount_invalid": amountInvalid
        case "spend_rule_account_invalid": "Pick accounts you can see."
        case "spend_rule_apply_from_future": "Pick today or an earlier day."
        case "spend_rule_retired": "This rule has stopped. Add a new one instead."
        case "spend_rule_order_mismatch": "The rules changed elsewhere. Reload and try again."
        case "spend_target_invalid": "Spend cannot be sent there."
        case "spend_target_inactive": "This item has stopped by that day."
        case AllowanceCopy.soleMemberRefusal: AllowanceCopy.soleMember
        default: (error as? NestError)?.code == .notFound ? "This rule no longer exists." : fallback
        }
    }
}

/// The arguments `create_spend_rule`, `update_spend_rule`, `delete_spend_rule`
/// and `preview_spend_rule` share: the rule, its target on a create, its
/// conditions, the backdate, and whether a preview retires it.
struct SpendRuleParams: Encodable, Equatable, Sendable {
    var ruleID: String?
    var target: SpendTarget?
    var conditions: SpendRuleConditions?
    var applyFrom: String?
    var retire = false

    enum CodingKeys: String, CodingKey {
        case ruleID = "p_rule_id"
        case targetKind = "p_target_kind"
        case budgetLineID = "p_budget_line_id"
        case allowanceMemberID = "p_allowance_member_id"
        case descriptionPattern = "p_description_pattern"
        case descriptionMatch = "p_description_match"
        case upCategoryIDs = "p_up_category_ids"
        case accountIDs = "p_account_ids"
        case amountCents = "p_amount_cents"
        case amountMinCents = "p_amount_min_cents"
        case amountMaxCents = "p_amount_max_cents"
        case textPattern = "p_text_pattern"
        case applyFrom = "p_apply_from"
        case retire = "p_retire"
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(ruleID, forKey: .ruleID)
        try c.encodeIfPresent(target?.kind, forKey: .targetKind)
        try c.encodeIfPresent(target?.budgetLineId, forKey: .budgetLineID)
        try c.encodeIfPresent(target?.allowanceMemberId, forKey: .allowanceMemberID)
        try c.encodeIfPresent(conditions?.descriptionPattern, forKey: .descriptionPattern)
        try c.encodeIfPresent(conditions?.descriptionMatch, forKey: .descriptionMatch)
        try c.encodeIfPresent(conditions?.upCategoryIds, forKey: .upCategoryIDs)
        try c.encodeIfPresent(conditions?.accountIds, forKey: .accountIDs)
        try c.encodeIfPresent(conditions?.amountCents, forKey: .amountCents)
        try c.encodeIfPresent(conditions?.amountMinCents, forKey: .amountMinCents)
        try c.encodeIfPresent(conditions?.amountMaxCents, forKey: .amountMaxCents)
        try c.encodeIfPresent(conditions?.textPattern, forKey: .textPattern)
        try c.encodeIfPresent(applyFrom, forKey: .applyFrom)
        if retire { try c.encode(true, forKey: .retire) }
    }

    /// The arguments `delete_spend_rule` takes.
    var deleteParams: DeleteParams { DeleteParams(ruleID: ruleID ?? "", applyFrom: applyFrom) }

    struct DeleteParams: Encodable, Sendable {
        let ruleID: String
        let applyFrom: String?

        enum CodingKeys: String, CodingKey {
            case ruleID = "p_rule_id"
            case applyFrom = "p_apply_from"
        }
    }
}

/// One row of `preview_spend_rule`: a transaction a change would move, from where to where.
struct SpendRuleMove: Codable, Equatable, Sendable, Identifiable {
    let transactionId: String
    let postedAt: String
    let status: String
    let amountCents: Int64
    let fromTargetKind: SpendTargetKind
    let fromBudgetLineId: String?
    let fromAllowanceMemberId: String?
    let toTargetKind: SpendTargetKind
    let toBudgetLineId: String?
    let toAllowanceMemberId: String?

    var id: String { transactionId }

    var from: SpendTarget? {
        SpendTarget(
            kind: fromTargetKind, budgetLineId: fromBudgetLineId,
            allowanceMemberId: fromAllowanceMemberId)
    }

    var to: SpendTarget? {
        SpendTarget(kind: toTargetKind, budgetLineId: toBudgetLineId, allowanceMemberId: toAllowanceMemberId)
    }

    enum CodingKeys: String, CodingKey {
        case transactionId = "transaction_id"
        case postedAt = "posted_at"
        case status
        case amountCents = "amount_cents"
        case fromTargetKind = "from_target_kind"
        case fromBudgetLineId = "from_budget_line_id"
        case fromAllowanceMemberId = "from_allowance_member_id"
        case toTargetKind = "to_target_kind"
        case toBudgetLineId = "to_budget_line_id"
        case toAllowanceMemberId = "to_allowance_member_id"
    }
}

/// Every rule a target's editor reads, and the recent spend its preview matches against.
struct SpendRulesRows: Codable, Sendable, Equatable {
    /// Every live rule the member can see, in the household's order.
    var rules: [CurrentSpendRule] = []
    /// Every implicit item rule the member can see.
    var itemRules: [ItemSpendRule] = []
    var categories: [UpCategory] = []
    var accounts: [AccountDirectoryEntry] = []
    var lines: [BudgetLine] = []
    var members: [Member] = []
    /// The transactions posted since the preview window opened, newest first.
    var transactions: [LedgerTransaction] = []
    /// Where each of the window's spend transactions counts.
    var resolutions: [SpendResolutionRow] = []

    /// How many days back the live preview looks.
    static let previewDays = 90
    /// The most transactions the live preview reads.
    static let previewLimit = 1000

    static let rulesOrder = [Order(column: "sort_order"), Order(column: "created_at")]

    /// The tables behind the editor, the preview reading from local day `since`.
    /// Transactions and their resolution skip the row cache: a review elsewhere moves them.
    static func sources(since: String, calendar: Calendar = .current) -> [TableSource<SpendRulesRows>] {
        let start = TransactionFilters.dayStart(since, offset: 0, calendar: calendar) ?? since
        return [
            .table(CurrentSpendRule.self, order: rulesOrder) { $0.rules = $1 },
            .table(ItemSpendRule.self) { $0.itemRules = $1 },
            .table(UpCategory.self) { $0.categories = $1 },
            .table(AccountDirectoryEntry.self, order: [Order(column: "name")]) { $0.accounts = $1 },
            .table(BudgetLine.self) { $0.lines = $1 },
            .table(Member.self) { $0.members = $1 },
            .table(
                LedgerTransaction.self, filters: [.gte("posted_at", start), .neq("kind", "transfer")],
                order: TransactionListRows.order, limit: previewLimit, cached: false
            ) { $0.transactions = $1 },
            .rpc(
                SpendResolutionRow.function, params: SpendResolutionParams(start: since),
                as: SpendResolutionRow.self, cached: false
            ) { $0.resolutions = $1 },
        ]
    }

    /// `target`'s rules in the order they are tried.
    func rules(for target: SpendTarget) -> [CurrentSpendRule] {
        rules.filter { $0.target == target }
    }

    /// `target`'s implicit rule from its own details, if it is an item that has one.
    func itemRule(for target: SpendTarget) -> ItemSpendRule? {
        target.budgetLineId.flatMap { id in itemRules.first { $0.budgetLineId == id } }
    }

    /// Every visible live rule's id in the household's order after moving
    /// `target`'s rule `id` by `step` among `target`'s own rules; the other
    /// rules keep their places. Nil when the rule cannot move that way.
    func reordered(moving id: String, by step: Int, within target: SpendTarget) -> [String]? {
        let own = rules(for: target).map(\.id)
        guard let from = own.firstIndex(of: id), own.indices.contains(from + step) else { return nil }
        var moved = own
        moved.swapAt(from, from + step)
        var next = moved.makeIterator()
        return rules.map { own.contains($0.id) ? next.next()! : $0.id }
    }

    /// Every visible live rule's id in the household's order after moving the
    /// rule `id` by `step` among them all. Nil when the rule cannot move that way.
    func reordered(moving id: String, by step: Int) -> [String]? {
        var order = rules.map(\.id)
        guard let from = order.firstIndex(of: id), order.indices.contains(from + step) else { return nil }
        order.swapAt(from, from + step)
        return order
    }

    /// `order` with `id` moved to just ahead of the earliest of `ahead`; nil
    /// when it is ahead of them all already.
    static func order(_ order: [String], putting id: String, aheadOf ahead: Set<String>) -> [String]? {
        guard let from = order.firstIndex(of: id), let to = order.firstIndex(where: ahead.contains), to < from
        else { return nil }
        var moved = order
        moved.remove(at: from)
        moved.insert(id, at: to)
        return moved
    }
}

/// Turns a rule's conditions into words, naming its categories and accounts.
struct SpendRuleWords: Equatable, Sendable {
    let categories: [UpCategory]
    let accounts: [AccountDirectoryEntry]

    /// Each account the member can see, by its label.
    var accountOptions: [(id: String, name: String)] {
        accounts.compactMap { account in
            guard let id = account.id, let name = account.name else { return nil }
            return (id, accountLabel(name))
        }
    }

    /// Each condition of `conditions` in words: `Payee contains “Woolworths”`.
    func describe(_ conditions: SpendRuleConditions) -> [String] {
        var lines: [String] = []
        if let pattern = conditions.descriptionPattern {
            lines.append(
                "Payee \(conditions.descriptionMatch == .equals ? "is" : "contains") “\(pattern)”")
        }
        if let ids = conditions.upCategoryIds {
            lines.append(
                "Category is \(ids.map { UpCategories.pickerLabel(categories, $0) }.joined(separator: ", "))")
        }
        if let ids = conditions.accountIds {
            let names = Dictionary(accountOptions.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
            lines.append("Account is \(ids.map { names[$0] ?? "an account" }.joined(separator: ", "))")
        }
        if let cents = conditions.amountCents {
            lines.append("Amount is \(MoneyFormat.cents(cents))")
        } else if let min = conditions.amountMinCents, let max = conditions.amountMaxCents {
            lines.append("Amount is \(MoneyFormat.cents(min)) to \(MoneyFormat.cents(max))")
        } else if let min = conditions.amountMinCents {
            lines.append("Amount is at least \(MoneyFormat.cents(min))")
        } else if let max = conditions.amountMaxCents {
            lines.append("Amount is at most \(MoneyFormat.cents(max))")
        }
        if let text = conditions.textPattern { lines.append("A note or message contains “\(text)”") }
        return lines
    }
}

extension CurrentSpendRule {
    /// Where the rule sends spend.
    var target: SpendTarget? {
        SpendTarget(kind: targetKind, budgetLineId: budgetLineId, allowanceMemberId: allowanceMemberId)
    }
}
