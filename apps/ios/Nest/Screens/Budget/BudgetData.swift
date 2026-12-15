import Foundation

/// Every row the Budget and Allowance screens read.
struct BudgetRows: Codable, Sendable, Equatable {
    var budgetLines: [BudgetLine] = []
    var memberAllowances: [MemberAllowance] = []
    var members: [Member] = []
    /// Every account a line can name or be funded from, a co-member's spending
    /// account by name only.
    var accounts: [AccountDirectoryEntry] = []
    var savingsGoals: [SavingsGoal] = []
    var temporaryItems: [TemporaryItem] = []
    /// The generic breakdowns, which own their derived line's name and group.
    var breakdowns: [Breakdown] = []
    /// The super profiles, whose linked balance accounts cannot fund a line.
    var superProfiles: [SuperProfile] = []
    /// The household default item over time.
    var defaultLines: [HouseholdDefaultBudgetLine] = []
    /// The lines spending has ever counted toward: retired, never deleted.
    var countedSpendLineIDs: [String] = []
    /// The household row, whose timezone decides which budget lines apply today.
    var households: [Household] = []
    /// The rates a line priced in another currency converts at.
    var exchangeRates: [ExchangeRate] = []

    /// The tables, with super profiles scoped to `financialYear` as the PWA reads them.
    static func sources(financialYear: Int) -> [TableSource<BudgetRows>] {
        [
            .table(BudgetLine.self) { $0.budgetLines = $1 },
            .table(MemberAllowance.self) { $0.memberAllowances = $1 },
            .table(Member.self) { $0.members = $1 },
            .table(AccountDirectoryEntry.self, order: [Order(column: "name")]) { $0.accounts = $1 },
            .table(SavingsGoal.self) { $0.savingsGoals = $1 },
            .table(TemporaryItem.self) { $0.temporaryItems = $1 },
            .table(Breakdown.self) { $0.breakdowns = $1 },
            .table(SuperProfile.self, filters: [.eq("financial_year", String(financialYear))]) {
                $0.superProfiles = $1
            },
            .table(HouseholdDefaultBudgetLine.self) { $0.defaultLines = $1 },
            .rpc(Self.countedSpendFunction, as: String.self) { $0.countedSpendLineIDs = $1 },
            .table(Household.self) { $0.households = $1 },
            .table(ExchangeRate.self, order: [Order(column: "currency")]) { $0.exchangeRates = $1 },
        ]
    }

    /// The household's timezone (`households.timezone`); the device's until it loads.
    var timeZone: TimeZone { Household.timeZone(of: households) }

    /// The household's local day (`YYYY-MM-DD`) at `now`.
    func today(at now: Date) -> String { InflowsPresentation.isoDate(now, in: timeZone) }

    /// The function listing the lines spending has counted toward, invalidated
    /// with every budget-line write.
    static let countedSpendFunction = "budget_lines_with_counted_spend"

    /// The allowances the household budgets with: none when it has one member.
    var allowances: [MemberAllowance] { MemberAllowance.budgeted(memberAllowances, members: members) }

    /// Whether the household has exactly one member, who budgets with plain items.
    var isSoleMember: Bool { members.count == 1 }

    /// Whether spending has counted toward the line `id`, so it can be retired but not deleted.
    func hasCountedSpend(_ id: String) -> Bool { countedSpendLineIDs.contains(id) }

    /// Whether the line `id` is the household default on the local day `day` or later.
    func isDefault(_ id: String, from day: String) -> Bool {
        let ordered = defaultLines.sorted { $0.validFrom < $1.validFrom }
        let inForce = ordered.last { $0.validFrom <= day }
        return inForce?.budgetLineId == id
            || ordered.contains { $0.validFrom > day && $0.budgetLineId == id }
    }

    /// The accounts a line or allowance may be funded from: every account but a
    /// super fund's balance account, which is not spendable.
    var fundingAccounts: [(id: String, name: String)] {
        let superIDs = Set(superProfiles.compactMap(\.linkedAccountId))
        return accounts.compactMap { account in
            guard let id = account.id, let name = account.name, !superIDs.contains(id) else {
                return nil
            }
            return (id, name)
        }
    }

    /// The engine input at `now`: the lines and allowances in the shape
    /// `budgetOverview` reads, totalled over the lines active on the household's local day.
    func input(now: Date) -> BudgetOverviewInput {
        BudgetOverviewInput(
            lines: budgetLines.map(BudgetOverviewInput.Line.init),
            allowances: allowances.map(BudgetOverviewInput.Allowance.init),
            temporaryItems: temporaryItems.map(BudgetOverviewInput.Temporary.init),
            now: SummaryRows.iso(now), today: today(at: now))
    }
}

extension BudgetRows {
    private enum CodingKeys: String, CodingKey {
        case budgetLines, memberAllowances, members, accounts, savingsGoals, temporaryItems
        case breakdowns, superProfiles, defaultLines, countedSpendLineIDs, households
        case exchangeRates
    }

    /// Decodes the rows, reading an absent lifespan, counted-spend, household or exchange-rate list as empty.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            budgetLines: try c.decode([BudgetLine].self, forKey: .budgetLines),
            memberAllowances: try c.decode([MemberAllowance].self, forKey: .memberAllowances),
            members: try c.decode([Member].self, forKey: .members),
            accounts: try c.decode([AccountDirectoryEntry].self, forKey: .accounts),
            savingsGoals: try c.decode([SavingsGoal].self, forKey: .savingsGoals),
            temporaryItems: try c.decode([TemporaryItem].self, forKey: .temporaryItems),
            breakdowns: try c.decode([Breakdown].self, forKey: .breakdowns),
            superProfiles: try c.decode([SuperProfile].self, forKey: .superProfiles),
            defaultLines: try c.decodeIfPresent(
                [HouseholdDefaultBudgetLine].self, forKey: .defaultLines) ?? [],
            countedSpendLineIDs: try c.decodeIfPresent([String].self, forKey: .countedSpendLineIDs)
                ?? [],
            households: try c.decodeIfPresent([Household].self, forKey: .households) ?? [],
            exchangeRates: try c.decodeIfPresent([ExchangeRate].self, forKey: .exchangeRates) ?? [])
    }
}

/// The engine's `BudgetOverviewInput`, keyed as `@nest/plan` reads it.
struct BudgetOverviewInput: Encodable, Sendable {
    struct Line: Encodable, Sendable {
        let group: BudgetGroup
        let amountCents: Int
        let frequency: Frequency
        let interval: Int?
        let allowanceMemberId: String?
        var startsOn: String?
        var retiredOn: String?

        init(
            group: BudgetGroup, amountCents: Int, frequency: Frequency, interval: Int?,
            allowanceMemberId: String?
        ) {
            self.group = group
            self.amountCents = amountCents
            self.frequency = frequency
            self.interval = interval
            self.allowanceMemberId = allowanceMemberId
        }

        init(_ line: BudgetLine) {
            group = line.lineGroup
            amountCents = line.amountCents
            frequency = line.frequency
            interval = line.intervalCount
            allowanceMemberId = line.allowanceMemberId
            startsOn = line.startsOn
            retiredOn = line.retiredOn
        }
    }

    struct Allowance: Encodable, Sendable {
        let memberId: String
        let amountCents: Int
        let frequency: Frequency
        let interval: Int?

        init(_ allowance: MemberAllowance) {
            memberId = allowance.memberId
            amountCents = allowance.amountCents
            frequency = allowance.frequency
            interval = allowance.intervalCount
        }
    }

    struct Temporary: Encodable, Sendable {
        let contributionCents: Int
        let targetDate: String

        init(_ item: TemporaryItem) {
            contributionCents = item.contributionCents
            targetDate = item.targetDate
        }
    }

    let lines: [Line]
    let allowances: [Allowance]
    let temporaryItems: [Temporary]
    let now: String
    /// The household's local day; only lines active on it count toward the totals.
    var today: String?
}
