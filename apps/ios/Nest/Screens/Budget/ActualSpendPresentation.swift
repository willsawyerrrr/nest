import Foundation

/// The Spending and Allowance screens' copy and figures: each item, allowance and
/// group against its plan, and the spend counting toward Not budgeted.
enum ActualSpendPresentation {
    /// What the bar's period is: this pay cycle's or calendar month's spend, or an
    /// earlier one's, by its `noun`.
    static func heading(_ noun: String, isCurrent: Bool) -> String {
        "Spent \(isCurrent ? "this" : "that") \(noun)"
    }

    /// What the bar says of a period shorter than a whole pay cycle.
    static let cutNote = "Shorter than usual, from a change of pay cycle"


    /// `12 Nov 2026 – 25 Nov 2026`.
    static func periodLabel(_ period: SpendPeriod) -> String {
        "\(InflowsPresentation.formatIsoDate(period.periodStart)) – \(InflowsPresentation.formatIsoDate(period.periodEnd))"
    }

    /// A window's name: `This fortnight`, `Nov 2026`, `Oct – Dec 2026`, `FY2027`.
    static func windowLabel(_ window: SpendWindow, periods: BudgetSpendPeriods, isCurrent: Bool)
        -> String
    {
        switch window {
        case .payCycle:
            "\(isCurrent ? "This" : "That") \(SpendingRange.payCycle.noun(payCycle: periods.cadence))"
        case .month: monthLabel(periods.month.periodStart, withYear: true)
        case .quarter:
            "\(monthLabel(periods.quarter.periodStart, withYear: false)) – \(monthLabel(periods.quarter.periodEnd, withYear: true))"
        case .year: periods.yearLabel
        }
    }

    private static let months = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]

    private static func monthLabel(_ iso: String, withYear: Bool) -> String {
        let (year, month, _) = SpendDates.parts(iso)
        let name = months[month - 1]
        return withYear ? "\(name) \(year)" : name
    }

    /// `$45.10 not budgeted`, with any pending part.
    static func notBudgeted(_ totals: SpendTotals) -> String {
        "\(MoneyFormat.cents(Int(totals.totalCents))) not budgeted\(pendingSuffix(totals))"
    }

    /// ` (incl. $12.00 pending)`, or nothing with none pending.
    static func pendingSuffix(_ totals: SpendTotals) -> String {
        totals.pendingCents == 0
            ? "" : " (incl. \(MoneyFormat.cents(Int(totals.pendingCents))) pending)"
    }

    /// A group's spend beside its planned subtotal.
    struct GroupSpend: Equatable {
        /// `$412.50 spent`, with any pending part.
        let spent: String
        /// `$87.50 left`, or `$12.00 over` once spend passes the plan.
        let remaining: String
        /// Positive while under the plan, negative once over, zero on it.
        let sign: MoneySign
    }

    /// `partOfPlan` states the plan, for a period covering only part of the subtotal above.
    static func groupSpend(plannedCents: Int64, spent: SpendTotals, partOfPlan: Bool = false)
        -> GroupSpend
    {
        let left = plannedCents - spent.totalCents
        return GroupSpend(
            spent:
                "\(MoneyFormat.cents(Int(spent.totalCents)))\(partOfPlan ? " of \(MoneyFormat.cents(Int(plannedCents)))" : "") spent\(pendingSuffix(spent))",
            remaining: remaining(left, under: "left"),
            sign: MoneySign(cents: Int(left)))
    }

    /// An item's or allowance's spend over its own window, and over the year to date.
    struct ItemSpend: Equatable {
        /// `Nov 2026 · $120.00 of $150.00`, with any pending part.
        let period: String
        /// `$30.00 left` or `$12.00 over`.
        let remaining: String
        let sign: MoneySign
        /// `FY2027 to date · $1,020.00 of $1,100.00`; nil until the year has loaded.
        let toDate: String?
        /// `$80.00 under` or `$20.00 over` what should have accrued.
        let toDateRemaining: String?
        let toDateSign: MoneySign
    }

    static func itemSpend(
        window: String, spent: SpendTotals, plannedCents: Int64, yearLabel: String,
        toDate: SpendTotals?, accruedCents: Int64
    ) -> ItemSpend {
        let left = plannedCents - spent.totalCents
        let ahead = toDate.map { accruedCents - $0.totalCents }
        return ItemSpend(
            period:
                "\(window) · \(MoneyFormat.cents(Int(spent.totalCents))) of \(MoneyFormat.cents(Int(plannedCents)))\(pendingSuffix(spent))",
            remaining: remaining(left, under: "left"),
            sign: MoneySign(cents: Int(left)),
            toDate: toDate.map {
                "\(yearLabel) to date · \(MoneyFormat.cents(Int($0.totalCents))) of \(MoneyFormat.cents(Int(accruedCents)))"
            },
            toDateRemaining: ahead.map { remaining($0, under: "under") },
            toDateSign: MoneySign(cents: Int(ahead ?? 0)))
    }

    private static func remaining(_ cents: Int64, under: String) -> String {
        cents < 0
            ? "\(MoneyFormat.cents(Int(-cents))) over" : "\(MoneyFormat.cents(Int(cents))) \(under)"
    }
}

/// The budget's figures against actual spend, over `spend`'s periods.
struct BudgetSpendPresentation {
    let presentation: BudgetPresentation
    let spend: BudgetSpend
    let isCurrent: Bool

    private var rows: BudgetRows { presentation.content.rows }
    private var overview: BudgetOverview { presentation.content.overview }

    /// The spend counting toward Not budgeted over the span shown; nil until it has loaded.
    var notBudgeted: String? {
        spend.spend(spend.periods.range.window).map { ActualSpendPresentation.notBudgeted($0[.notBudgeted]) }
    }

    /// The line `id`'s spend over its window and the year to date; nil for a
    /// line not yet started, one managed in Up (its transfers are never spend),
    /// or until its window's spend has loaded. Viewing an
    /// earlier span, the plan is the share of the window the line was in it.
    func line(id: String) -> ActualSpendPresentation.ItemSpend? {
        guard let index = rows.budgetLines.firstIndex(where: { $0.id == id }) else { return nil }
        let line = rows.budgetLines[index]
        guard !line.isUpcoming(on: presentation.today), !line.isManagedInUp else { return nil }
        return item(
            SpendWindow(
                line.frequency, interval: line.intervalCount, payCycle: spend.periods.cadence),
            amounts: overview.lines[index], startsOn: line.startsOn, retiredOn: line.retiredOn,
            prorating: presentation.viewing == nil ? nil : line, spent: { $0[.budgetLine(id)] })
    }

    /// `memberID`'s allowance spend: what counts toward it and every line drawn
    /// from it that the signed-in member can see.
    func allowance(of memberID: String) -> ActualSpendPresentation.ItemSpend? {
        guard let allowance = presentation.allowance(of: memberID),
            let summary = overview.allowances.first(where: { $0.memberId == memberID })
        else { return nil }
        return item(
            SpendWindow(
                allowance.frequency, interval: allowance.intervalCount,
                payCycle: spend.periods.cadence),
            amounts: summary.allowance, startsOn: nil, retiredOn: nil, spent: { allowanceSpend(memberID, in: $0) })
    }

    /// A group's spend over the span shown: its lines' (a drawn line's counting in its
    /// allowance) and, for Discretionary, every allowance's, against its plan bar what Up
    /// transfers itself.
    func group(_ section: BudgetGroupSection) -> ActualSpendPresentation.GroupSpend? {
        guard let shown = spend.spend(spend.periods.range.window) else { return nil }
        var total = rows.budgetLines
            .filter { $0.lineGroup == section.group && $0.allowanceMemberId == nil }
            .reduce(SpendTotals()) { $0 + shown[.budgetLine($1.id)] }
        if section.group == .discretionary {
            total = rows.allowances.reduce(total) { $0 + allowanceSpend($1.memberId, in: shown) }
        }
        return ActualSpendPresentation.groupSpend(
            plannedCents: spend.periods.ofTurn(
                section.subtotalCents - presentation.managedCents(in: section.group)),
            spent: total,
            partOfPlan: spend.periods.isCut)
    }

    private func allowanceSpend(_ memberID: String, in spend: TargetSpend) -> SpendTotals {
        rows.budgetLines.filter { $0.allowanceMemberId == memberID }
            .reduce(spend[.allowance(memberID)]) { $0 + spend[.budgetLine($1.id)] }
    }

    private func item(
        _ window: SpendWindow, amounts: BudgetSummary.Amounts, startsOn: String?, retiredOn: String?,
        prorating line: BudgetLine? = nil, spent: (TargetSpend) -> SpendTotals
    ) -> ActualSpendPresentation.ItemSpend? {
        let periods = spend.periods
        let window = window.within(periods.range)
        guard let period = spend.spend(window) else { return nil }
        let planned = window.plannedCents(amounts, over: periods)
        return ActualSpendPresentation.itemSpend(
            window: ActualSpendPresentation.windowLabel(window, periods: periods, isCurrent: isCurrent),
            spent: spent(period),
            plannedCents: line?.prorated(planned, over: periods.period(window)) ?? planned,
            yearLabel: periods.yearLabel, toDate: spend.yearToDate.map(spent),
            accruedCents: periods.accruedCents(
                annualCents: amounts.annualCents, startsOn: startsOn, retiredOn: retiredOn))
    }
}
