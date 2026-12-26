import Foundation

/// Names spend targets and lists those a transaction may be sent to, from the
/// lines, allowances and members the signed-in member can see.
struct SpendTargets: Equatable, Sendable {
    var lines: [BudgetLine] = []
    var allowances: [MemberAllowance] = []
    var members: [Member] = []
    var currentMemberID: String?

    static let notBudgetedName = "Not budgeted"

    /// `Groceries`, `Your allowance`, `Ada’s allowance` or `Not budgeted`.
    func name(_ target: SpendTarget) -> String {
        switch target {
        case .budgetLine(let id): lines.first { $0.id == id }?.name ?? "A budget item"
        case .allowance(let id) where id == currentMemberID: "Your allowance"
        case .allowance(let id):
            BudgetPresentation.allowanceName(members.first { $0.id == id }?.name ?? "A member")
        case .notBudgeted: Self.notBudgetedName
        }
    }

    /// The targets a transaction posted on local day `day` may be sent to: each
    /// group's items live that day (bar those managed in Up), the member's own allowance (none in a
    /// household with one member), and Not budgeted.
    func choices(on day: String) -> [SpendChoiceSection] {
        let byName: (BudgetLine, BudgetLine) -> Bool = {
            $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
        let groups = BudgetGroup.allCases.compactMap { group -> SpendChoiceSection? in
            let live = lines.filter {
                $0.lineGroup == group && !$0.isManagedInUp && $0.isActive(on: day)
            }.sorted(by: byName)
            return live.isEmpty
                ? nil
                : SpendChoiceSection(
                    title: group.title,
                    choices: live.map { SpendChoice(target: .budgetLine($0.id), name: $0.name) })
        }
        var other: [SpendChoice] = []
        if let own = currentMemberID,
            MemberAllowance.budgeted(allowances, members: members).contains(where: { $0.memberId == own })
        {
            other.append(SpendChoice(target: .allowance(own), name: name(.allowance(own))))
        }
        other.append(SpendChoice(target: .notBudgeted, name: Self.notBudgetedName))
        return groups + [SpendChoiceSection(title: "Other", choices: other)]
    }
}

extension SpendTargets {
    /// The targets as `userID`'s member sees them.
    init(lines: [BudgetLine], allowances: [MemberAllowance], members: [Member], userID: String?) {
        self.init(
            lines: lines, allowances: allowances, members: members,
            currentMemberID: members.first { $0.userId == userID }?.id)
    }

    /// Where each of `transactions` counts, keyed by transaction, from
    /// `resolutions`, each with the prompt its payee's `history` raises on local
    /// day `today`; no prompts without a history.
    func countsToward(
        _ transactions: [LedgerTransaction], resolutions: [SpendResolutionRow],
        history: PayeeHistory? = nil, today: String = "", calendar: Calendar = .current
    ) -> [String: CountsToward] {
        let byTransaction = Dictionary(grouping: resolutions, by: \.transactionId)
        return transactions.reduce(into: [:]) { result, transaction in
            var counts = CountsToward(
                transaction, resolution: byTransaction[transaction.id] ?? [], targets: self,
                calendar: calendar)
            if let history, let reason = byTransaction[transaction.id]?.first?.reason {
                counts?.prompt = history.prompt(for: transaction, reason: reason, targets: self, today: today)
            }
            result[transaction.id] = counts
        }
    }
}

struct SpendChoice: Equatable, Hashable, Sendable, Identifiable {
    let target: SpendTarget
    let name: String
    var id: SpendTarget { target }
}

struct SpendChoiceSection: Equatable, Sendable, Identifiable {
    let title: String
    let choices: [SpendChoice]
    var id: String { title }
}

/// Where a transaction counts, why, and where else it may be sent.
struct CountsToward: Equatable, Sendable {
    /// The target's name, or `Split` across several.
    let name: String
    /// `Chosen by hand`, `By a rule`, `Matches the item’s details`, `Suggested` or `By default`.
    let reason: String
    let pending: Bool
    /// Whether a member's choice placed it, so it can return to automatic.
    let isChosen: Bool
    let current: SpendTarget?
    let choices: [SpendChoiceSection]
    /// The transaction's local posting day.
    let postedOn: String
    /// What the transaction's payee prompts: a new payee, or a suggested rule.
    var prompt: PayeePrompt?

    /// Whether no rule or member has placed the transaction's payee before.
    var isNewPayee: Bool {
        if case .newPayee = prompt { true } else { false }
    }

    /// `Counts toward Groceries`.
    var summary: String { "Counts toward \(name)" }

    /// `By a rule · Counts while pending`.
    var detail: String { pending ? "\(reason) · Counts while pending" : reason }

    /// Where `transaction` counts from its resolution rows; nil when none, as for a
    /// transfer or income, which count toward nothing.
    init?(
        _ transaction: LedgerTransaction, resolution: [SpendResolutionRow], targets: SpendTargets,
        calendar: Calendar = .current
    ) {
        guard let first = resolution.first else { return nil }
        let single = resolution.count == 1 ? first.target : nil
        name = resolution.count > 1 ? "Split" : single.map(targets.name) ?? SpendTargets.notBudgetedName
        reason = Self.reason(first.reason)
        pending = first.status == "pending"
        isChosen = first.reason == .memberChoice || first.reason == .confirmedSuggestion
        current = single
        postedOn = GiftsPresentation.localDate(transaction.postedAt, calendar: calendar)
        choices = targets.choices(on: postedOn)
    }

    static func reason(_ reason: SpendResolutionReason) -> String {
        switch reason {
        case .memberChoice: "Chosen by hand"
        case .confirmedSuggestion: "Confirmed suggestion"
        case .rule: "By a rule"
        case .itemDetails: SpendRuleCopy.itemDetailsReason
        case .suggestion: "Suggested"
        case .default: "By default"
        }
    }

    /// The fixed copy a refused choice shows.
    static func failure(_ error: Error) -> String {
        switch (error as? NestError)?.refusal {
        case "spend_target_inactive": "That item isn’t live on the day this was paid. Pick another."
        case "spend_target_invalid": "Spend can’t be sent there. Pick another."
        case "transaction_not_spend": "This transaction isn’t spend, so it counts toward nothing."
        case AllowanceCopy.soleMemberRefusal: AllowanceCopy.soleMember
        default: (error as? NestError)?.userMessage ?? NestError(.unknown).userMessage
        }
    }
}
