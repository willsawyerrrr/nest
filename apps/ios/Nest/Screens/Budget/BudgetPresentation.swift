import Foundation

extension Frequency {
    /// The cadence as the PWA's `formatFrequency` labels it: `Weekly`, `Every 3 weeks`.
    func label(interval: Int?) -> String {
        switch self {
        case .weekly: "Weekly"
        case .fortnightly: "Fortnightly"
        case .monthly: "Monthly"
        case .quarterly: "Quarterly"
        case .biannual: "Biannually"
        case .annual: "Annually"
        case .everyNWeeks: Self.every(interval, unit: "week")
        case .everyNMonths: Self.every(interval, unit: "month")
        }
    }

    private static func every(_ interval: Int?, unit: String) -> String {
        guard let interval, interval >= 1 else { return "Every N \(unit)s" }
        return interval == 1 ? "Every \(unit)" : "Every \(interval) \(unit)s"
    }
}

extension BudgetGroup {
    var title: String {
        switch self {
        case .needs: "Needs"
        case .wants: "Wants"
        case .discretionary: "Discretionary"
        case .temporary: "Temporary"
        case .savings: "Savings"
        case .investments: "Investments"
        }
    }
}

/// An account or goal name without its leading emoji (the Up account icon), as the PWA's `accountLabel` strips it.
func accountLabel(_ name: String) -> String {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let first = trimmed.first, let scalar = first.unicodeScalars.first,
        scalar.properties.isEmojiPresentation || (scalar.properties.isEmoji && scalar.value > 0x238C)
    else { return trimmed }
    let rest = trimmed.dropFirst().trimmingCharacters(in: .whitespacesAndNewlines)
    return rest.isEmpty ? trimmed : rest
}

/// One budget line as listed: its amount on its own cadence, and its figure in the period shown.
struct BudgetLineRow: Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let amountCents: Int
    let cadence: String
    /// The figure lines sort by, whichever period is shown.
    let fortnightlyCents: Int64
    let periodCents: Int64
    var period = PlanPeriod.fortnightly
    /// Where the line sends its money: its allowance, goal or funding account.
    let route: String?
    /// The page managing or cancelling the subscription the line pays for.
    var managementURL: URL?
    /// What a derived line rolls up from; `nil` for a manual line.
    var source: DerivedSource?
    /// The day a line not yet started starts; `nil` once it is in the plan.
    var startsOn: String?
    /// Whether spending has counted toward the line, so it stops rather than deletes.
    var hasCountedSpend = false
    /// Whether Up keeps the line, so nothing here changes it.
    var isManagedInUp = false
    /// The day the line started, when that falls inside an earlier span being viewed.
    var startedOn: String?
    /// The day the line stopped, when that falls inside an earlier span being viewed.
    var stoppedOn: String?
    /// A Temporary line's last active day, when that falls inside an earlier span being viewed.
    var endedOn: String?
    /// The last day a line listed for today applies, when it has an end.
    var endsOn: String?
    /// Whether the line can still be stopped: one already due to end cannot, unless it is Temporary.
    var canStop = true
    /// Whether what is coming to the line, a change or an end, can be undone.
    var canKeep = false
    /// What the line changes to and when: `From 10 Jan 2027: $149.99 annually`.
    var change: String?
    /// Whether the line is still live today, so its spend rules can be edited.
    var isLive = true

    /// The price as charged, for a line in another currency: `US$27.50`.
    var foreignPrice: String?

    /// The cadence, route, any foreign price, any start, stop or end day and who keeps the line,
    /// as the row's subtitle reads them.
    var subtitle: String {
        [
            cadence, route, foreignPrice, lifespanNote, change, endsOn.map(BudgetLifespanCopy.ends),
            isManagedInUp ? GoalsPresentation.managedLabel : nil,
        ]
            .compactMap { $0 }.joined(separator: " · ")
    }

    /// Any start or stop day alone: `Starts 10 Dec 2026`; `nil` with none. A coming end is not one.
    var lifespanNote: String? {
        let notes = [
            startsOn.map(BudgetLifespanCopy.starts), startedOn.map(BudgetLifespanCopy.started),
            stoppedOn.map(BudgetLifespanCopy.stopped), endedOn.map(BudgetLifespanCopy.ended),
        ]
        .compactMap { $0 }
        return notes.isEmpty ? nil : notes.joined(separator: " · ")
    }

    /// Where a derived line's amount comes from and is edited.
    enum DerivedSource: Equatable, Sendable {
        case gifts
        case breakdown(id: String)

        /// The screen the line's chevron opens.
        var route: Route { self == .gifts ? .gifts : .breakdowns }
    }
}

/// How the lines within each Budget group are ordered.
enum BudgetLineSortKey: String, SortKey {
    case `default`, name, amount

    var label: String {
        switch self {
        case .default: "Default"
        case .name: "Name"
        case .amount: "Amount"
        }
    }
    static let storageKey = "budget-line-sort"
    static let defaultKey = Self.default
}

typealias BudgetLineSort = SortPreference<BudgetLineSortKey>

struct BudgetGroupSection: Equatable, Identifiable, Sendable {
    let group: BudgetGroup
    let subtotalCents: Int64
    var period = PlanPeriod.fortnightly
    let lines: [BudgetLineRow]

    var id: BudgetGroup { group }
    var title: String { group.title }
}

/// One member's allowance. `drawn` and `remaining` are the owner's alone.
struct AllowanceRow: Equatable, Identifiable, Sendable {
    let memberID: String
    let title: String
    let amountCents: Int
    let cadence: String
    /// The allowance, and what is drawn and left of it, in `period`.
    let periodCents: Int64
    let drawnCents: Int64?
    let remainingCents: Int64?
    var period = PlanPeriod.fortnightly
    /// The account funding the allowance, shown on a co-member's row.
    var route: String?

    var id: String { memberID }
    var isOwn: Bool { drawnCents != nil }

    /// The share of the allowance drawn, capped at the whole.
    var usedFraction: Double {
        guard let drawnCents, periodCents > 0 else { return 0 }
        return min(1, Double(drawnCents) / Double(periodCents))
    }
}

/// The Budget, Spending and Allowance screens' derived rows, mirroring the PWA's
/// `BudgetLineList`, `MemberAllowanceList` and `AllowanceScreen` so both
/// surfaces list, route and label the engine's figures identically.
struct BudgetPresentation: Sendable {
    let content: BudgetContent
    /// The period the plan's figures are shown in.
    var period = PlanPeriod.fortnightly
    /// The range the Spending screen is viewing.
    var range = SpendingRange.payCycle
    /// The earlier span of `range` the Spending screen is viewing; `nil` for today's.
    var viewing: SpendPeriod?

    /// What the Allowance screen says an allowance is: a budgeting envelope, not extra money.
    static let allowanceNote =
        "Items drawn from it count against it, not on top of it."
    /// The overdraw guard, as fixed copy: the database refuses an item or an
    /// allowance change that would break it.
    static let overdrawGuard =
        "An item cannot draw more than is left in the allowance, and an allowance cannot be lowered below what is already drawn from it."

    private var rows: BudgetRows { content.rows }

    /// Whether the household has one member, who budgets with plain items and no allowance.
    var isSoleMember: Bool { rows.isSoleMember }

    /// The household's local day the screen reads lifespans on.
    var today: String { rows.today(at: content.now) }

    private var allowanceNames: [String: String] {
        Dictionary(
            rows.members.map { ($0.id, Self.allowanceName($0.name)) }, uniquingKeysWith: { $1 })
    }

    /// `Ada’s allowance`.
    static func allowanceName(_ memberName: String) -> String { "\(memberName)’s allowance" }

    private func row(_ line: BudgetLine, at index: Int) -> BudgetLineRow {
        let change = viewing == nil ? upcomingChange(to: line.id) : nil
        let stopped = viewing.flatMap { period in
            line.retiredOn.flatMap { $0 <= period.periodEnd ? $0 : nil }
        }
        return BudgetLineRow(
            id: line.id, name: line.name, amountCents: line.amountCents,
            cadence: line.frequency.label(interval: line.intervalCount),
            fortnightlyCents: content.overview.lines[index].fortnightlyCents,
            periodCents: content.overview.lines[index].cents(in: period), period: period,
            route: route(of: line),
            managementURL: line.managementUrl.flatMap(URL.init(string:)),
            source: line.isGiftLine
                ? .gifts : line.breakdownId.map { BudgetLineRow.DerivedSource.breakdown(id: $0) },
            startsOn: viewing == nil && line.isUpcoming(on: today) ? line.startsOn : nil,
            hasCountedSpend: rows.hasCountedSpend(line.id), isManagedInUp: line.isManagedInUp,
            startedOn: viewing.flatMap { period in
                line.startsOn.flatMap { $0 > period.periodStart ? $0 : nil }
            },
            stoppedOn: line.lineGroup == .temporary ? nil : stopped,
            endedOn: stopped == nil ? nil : line.endsOn,
            endsOn: viewing == nil && change == nil ? line.lastActiveDay : nil,
            canStop: change == nil && line.isOpen(on: today),
            canKeep: viewing == nil && (change != nil || canKeep(line)),
            change: change.map { changeLabel(from: line, to: $0) },
            isLive: !line.isRetired(on: today),
            foreignPrice: line.foreignCurrency.flatMap { currency in
                line.foreignAmountCents.map { MoneyFormat.foreign($0, currency: currency) }
            })
    }

    /// Whether the line's coming end can be cleared. A Temporary line's is edited instead.
    private func canKeep(_ line: BudgetLine) -> Bool {
        line.retiredOn != nil && line.lineGroup != .temporary && !line.isManagedInUp
            && !line.isRetired(on: today)
    }

    /// The version due to take over from the line `id` on a day still to come.
    func upcomingChange(to id: String) -> BudgetLine? {
        rows.budgetLines.filter { $0.replacesId == id && $0.isUpcoming(on: today) }
            .min { ($0.startsOn ?? "") < ($1.startsOn ?? "") }
    }

    /// Whether `line` is the change coming to another live line, shown on that
    /// line's row and never as an item of its own.
    private func isUpcomingChange(_ line: BudgetLine) -> Bool {
        guard line.isUpcoming(on: today), let replaced = line.replacesId.flatMap(self.line(id:))
        else { return false }
        return !replaced.isRetired(on: today)
    }

    /// What `change` makes of `line` and from when, naming only what differs.
    private func changeLabel(from line: BudgetLine, to change: BudgetLine) -> String {
        func price(_ of: BudgetLine) -> String {
            let foreign = of.foreignCurrency.flatMap { currency in
                of.foreignAmountCents.map { MoneyFormat.foreign($0, currency: currency) }
            }
            let cadence = of.frequency.label(interval: of.intervalCount).lowercased()
            return "\(foreign ?? MoneyFormat.cents(of.amountCents)) \(cadence)"
        }
        let differences = [
            change.name == line.name ? nil : change.name,
            price(change) == price(line) ? nil : price(change),
            change.lineGroup == line.lineGroup ? nil : "in \(change.lineGroup.title)",
            route(of: change) == route(of: line)
                ? nil : route(of: change).map { "from \($0)" } ?? "not routed",
        ]
        .compactMap { $0 }
        let detail = differences.isEmpty ? "new details" : differences.joined(separator: ", ")
        return "From \(Self.date(change.startsOn ?? today)): \(detail)"
    }

    /// Whether the line `id` is the household default on `day` or later.
    func isDefault(_ id: String, from day: String) -> Bool { rows.isDefault(id, from: day) }

    /// The lines that may take over from `id` as the default on `day`: open
    /// and started that day, not drawn from an allowance, managed in Up or `id` itself.
    func defaultCandidates(replacing id: String, on day: String) -> [(id: String, name: String)] {
        rows.budgetLines
            .filter {
                $0.id != id && $0.allowanceMemberId == nil && !$0.isManagedInUp && $0.isOpen(on: day)
                    && ($0.startsOn.map { $0 <= day } ?? true)
            }
            .sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
            .map { ($0.id, $0.name) }
    }

    /// The budget line `id`, as stored (or as the sandbox holds it).
    func line(id: String) -> BudgetLine? { rows.budgetLines.first { $0.id == id } }

    /// The breakdown owning the line `id`, when it is a generic derived line.
    func breakdown(owning id: String) -> Breakdown? {
        guard let breakdownID = line(id: id)?.breakdownId else { return nil }
        return rows.breakdowns.first { $0.id == breakdownID }
    }

    /// The member allowance row of `memberID`.
    func allowance(of memberID: String) -> MemberAllowance? {
        rows.allowances.first { $0.memberId == memberID }
    }

    /// The signed-in member's allowance as the one a Discretionary line may draw
    /// from, with what is left of it over a year, as the PWA's `allowanceChoices`;
    /// none in a household with one member.
    var allowanceChoices: [AllowanceChoice] {
        guard let own = content.currentMemberID, allowance(of: own) != nil,
            let summary = content.overview.allowances.first(where: { $0.memberId == own }),
            let member = rows.members.first(where: { $0.id == own })
        else { return [] }
        return [
            AllowanceChoice(
                memberId: own, name: Self.allowanceName(member.name),
                remainingAnnualCents: Int(summary.remaining.annualCents))
        ]
    }

    /// The annual cents drawn from `memberID`'s allowance that the signed-in member can read.
    func drawnAnnualCents(of memberID: String) -> Int {
        Int(content.overview.allowances.first { $0.memberId == memberID }?.drawn.annualCents ?? 0)
    }

    /// The goals a Savings/Investments line may link, as the form offers them.
    var goalOptions: [(id: String, name: String)] { rows.fundableGoals }

    /// The rates for the currencies a line may be priced in.
    var exchangeRates: [ExchangeRate] { rows.exchangeRates }

    /// The accounts a line or allowance may be funded from.
    var accountOptions: [(id: String, name: String)] { rows.fundingAccounts }

    /// The funding account's label for `memberID`'s allowance, when it has one.
    func allowanceRoute(of memberID: String) -> String? {
        guard let account = allowance(of: memberID)?.destinationAccountId else { return nil }
        return rows.accounts.first { $0.id == account }?.name.map(accountLabel)
    }

    /// Where `line` sends its money. A line drawn from an allowance names it; a
    /// savings or investments line names its goal, as does a Temporary line with a goal and no
    /// account, unless the goal only repeats its name; any other names its account.
    func route(of line: BudgetLine) -> String? {
        if let member = line.allowanceMemberId, let name = allowanceNames[member] {
            return name
        }
        if line.lineGroup == .savings || line.lineGroup == .investments {
            return rows.savingsGoals.first { $0.id == line.goalId }.map { accountLabel($0.name) }
        }
        if line.lineGroup == .temporary, line.destinationAccountId == nil, let goalID = line.goalId {
            return rows.savingsGoals.first { $0.id == goalID && $0.name != line.name }
                .map { accountLabel($0.name) }
        }
        return rows.accounts.first { $0.id == line.destinationAccountId }?.name.map(accountLabel)
    }

    /// The part of `group`'s subtotal Up moves itself, which no spend counts toward.
    func managedCents(in group: BudgetGroup) -> Int64 {
        rows.budgetLines.enumerated().reduce(0) { total, entry in
            let (index, line) = entry
            guard line.lineGroup == group, line.isManagedInUp else { return total }
            let cents = content.overview.lines[index].cents(in: period)
            if let viewing { return total + line.prorated(cents, over: viewing) }
            return total + (line.isActive(on: today) ? cents : 0)
        }
    }

    /// The six groups. For today's plan: the engine's subtotals over every
    /// line not yet retired (one not yet started shows its start day and is not
    /// totalled). For an earlier span being viewed: every line in the plan on
    /// any of its days, totalled over the share of the span each was in it.
    /// The signed-in member's allowance items are on the Allowance screen, not here.
    var groups: [BudgetGroupSection] {
        let own = content.currentMemberID
        let hasOwnAllowance = own != nil && rows.allowances.contains { $0.memberId == own }
        return BudgetGroup.allCases.map { group in
            BudgetGroupSection(
                group: group,
                subtotalCents: viewing.map { subtotal(group, over: $0) }
                    ?? content.overview.groupAmounts[group].cents(in: period),
                period: period,
                lines: rows.budgetLines.enumerated().compactMap { index, line in
                    guard line.lineGroup == group, isListed(line) else { return nil }
                    if hasOwnAllowance && line.allowanceMemberId == own { return nil }
                    return row(line, at: index)
                })
        }
    }

    /// Whether `line` is listed: in the plan during the span viewed, or for
    /// today's, not yet retired.
    private func isListed(_ line: BudgetLine) -> Bool {
        viewing.map(line.overlaps) ?? (!line.isRetired(on: today) && !isUpcomingChange(line))
    }

    /// `group`'s subtotal over `span`, as the engine totals it: each
    /// line not drawn from an allowance at the share of `span` it was in the
    /// plan, and every allowance in full in Discretionary.
    private func subtotal(_ group: BudgetGroup, over span: SpendPeriod) -> Int64 {
        let allowanceMembers = Set(rows.allowances.map(\.memberId))
        let lines = rows.budgetLines.enumerated().reduce(Int64(0)) { total, entry in
            let (index, line) = entry
            guard line.lineGroup == group,
                !(line.allowanceMemberId.map(allowanceMembers.contains) ?? false)
            else { return total }
            return total + line.prorated(content.overview.lines[index].cents(in: period), over: span)
        }
        guard group == .discretionary else { return lines }
        return content.overview.allowances.reduce(lines) { $0 + $1.allowance.cents(in: period) }
    }

    /// What an empty group says.
    func emptyText(_ section: BudgetGroupSection) -> String {
        viewing == nil
            ? "No \(section.title.lowercased()) items yet."
            : "No \(section.title.lowercased()) items that \(range.noun(payCycle: period))."
    }

    /// `groups` as the PWA's `BudgetLineList` lists them for `search` and `sort`:
    /// each group's lines whose name contains the trimmed search, ignoring case,
    /// in the chosen order, and while searching only the groups with a match.
    func groups(search: String, sort: BudgetLineSort) -> [BudgetGroupSection] {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return groups.compactMap { section in
            let matching =
                query.isEmpty
                ? section.lines : section.lines.filter { $0.name.lowercased().contains(query) }
            if !query.isEmpty && matching.isEmpty { return nil }
            return BudgetGroupSection(
                group: section.group, subtotalCents: section.subtotalCents, period: section.period,
                lines: Self.sorted(matching, by: sort))
        }
    }

    /// `default` keeps stored order; `name` (ignoring case) and `amount` (fortnightly,
    /// so the order holds in every period) sort ascending, reversed for descending.
    static func sorted(_ lines: [BudgetLineRow], by sort: BudgetLineSort) -> [BudgetLineRow] {
        switch sort.key {
        case .default: lines
        case .name: sort.sorted(lines) { $0.name.localizedCompare($1.name) }
        case .amount: sort.sorted(lines) { $0.fortnightlyCents.compared(to: $1.fortnightlyCents) }
        }
    }

    /// Every member's allowance, in the engine's order; only the owner's carries drawn and left.
    var allowances: [AllowanceRow] {
        content.overview.allowances.compactMap { summary in
            guard let allowance = rows.allowances.first(where: { $0.memberId == summary.memberId }),
                let member = rows.members.first(where: { $0.id == summary.memberId })
            else { return nil }
            let own = summary.memberId == content.currentMemberID
            return AllowanceRow(
                memberID: summary.memberId, title: Self.allowanceName(member.name),
                amountCents: allowance.amountCents,
                cadence: allowance.frequency.label(interval: allowance.intervalCount),
                periodCents: summary.allowance.cents(in: period),
                drawnCents: own ? summary.drawn.cents(in: period) : nil,
                remainingCents: own ? summary.remaining.cents(in: period) : nil,
                period: period,
                route: allowanceRoute(of: summary.memberId))
        }
    }

    /// The signed-in member's allowance, when they have one.
    var ownAllowance: AllowanceRow? { allowances.first(where: \.isOwn) }

    /// The lines drawn from the signed-in member's allowance, not yet retired.
    var drawnLines: [BudgetLineRow] {
        guard let own = content.currentMemberID else { return [] }
        return rows.budgetLines.enumerated().compactMap { index, line in
            line.allowanceMemberId == own && !line.isRetired(on: today) ? row(line, at: index) : nil
        }
    }

    /// `31 Mar 2027` for an ISO `YYYY-MM-DD` date.
    static func date(_ iso: String) -> String {
        let parts = iso.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3,
            let date = Calendar(identifier: .gregorian).date(
                from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
        else { return iso }
        return date.formatted(
            .dateTime.day().month(.abbreviated).year().locale(Locale(identifier: "en_AU")))
    }
}
