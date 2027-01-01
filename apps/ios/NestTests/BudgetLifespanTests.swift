import Foundation
import Testing

@testable import Nest

/// Budget item lifespans on the native side: which lines are active, what the
/// form writes for a start date, and the "Stop budgeting" form's rules.
@Suite struct BudgetLifespanTests {
    private func line(
        id: String = "b1", group: String = "needs", startsOn: String?, retiredOn: String? = nil,
        replacesId: String? = nil, amountCents: Int = 100_00
    ) throws -> BudgetLine
    {
        var row: [String: Any] = [
            "allowance_member_id": NSNull(), "amount_cents": amountCents, "breakdown_id": NSNull(),
            "created_at": "2026-01-01T00:00:00Z", "destination_account_id": NSNull(),
            "frequency": "fortnightly", "gift_recipient_member_id": NSNull(), "goal_id": NSNull(),
            "household_id": "h1", "id": id, "interval_count": NSNull(), "is_gift_line": false,
            "line_group": group, "management_url": NSNull(), "name": "Rent",
            "replaces_id": replacesId ?? NSNull(), "retired_on": retiredOn ?? NSNull(),
            "updated_at": "2026-01-01T00:00:00Z",
        ]
        row["starts_on"] = startsOn ?? NSNull()
        return try JSONDecoder().decode(
            BudgetLine.self, from: JSONSerialization.data(withJSONObject: row))
    }

    @Test func aLineIsActiveFromItsStartUntilItsRetirement() throws {
        let rent = try line(startsOn: "2026-01-01", retiredOn: "2026-10-10")
        #expect(!rent.isActive(on: "2025-12-31"))
        #expect(rent.isActive(on: "2026-10-09"))
        #expect(!rent.isActive(on: "2026-10-10"))
        #expect(rent.isRetired(on: "2026-10-10"))
        #expect(try line(startsOn: "2027-03-01").isUpcoming(on: "2026-11-25"))
        #expect(try line(startsOn: nil).isActive(on: "2026-11-25"))
    }

    @Test func aNewLineWritesItsStartAndAnEditOnlyAChangedOne() throws {
        var created = BudgetLineFormState(today: "2026-11-25")
        created.name = "Gym"
        created.amount = "25"
        #expect(created.input?.startsOn == "2026-11-25")

        var edited = BudgetLineFormState(initial: try line(startsOn: "2026-01-01"), today: "2026-11-25")
        #expect(edited.input?.startsOn == nil)
        edited.startsOn = "2025-07-01"
        #expect(edited.input?.startsOn == "2025-07-01")
    }

    @Test func changingFromADayNeedsADayAfterTheStart() throws {
        var form = BudgetLineFormState(initial: try line(startsOn: "2026-11-25"), today: "2026-11-25")
        #expect(form.canChangeFrom)
        form.changeFrom = "2026-11-25"
        #expect(!form.canSubmit)
        form.changeFrom = "2026-12-01"
        #expect(form.canSubmit)
    }

    @Test func changingFromADaySendsEveryDetailTheFormHolds() throws {
        var form = BudgetLineFormState(initial: try line(startsOn: "2026-01-01"), today: "2026-11-25")
        form.destinationAccountId = "essentials"
        form.managementUrl = ""
        form.changeFrom = "2026-12-01"
        let input = try #require(form.input)
        let data = try JSONEncoder().encode(
            BudgetLineChangeParams(budgetLineID: "b1", changeOn: "2026-12-01", input: input))
        let json = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(json["p_change_on"] as? String == "2026-12-01")
        #expect(json["p_line_group"] as? String == "needs")
        #expect(json["p_interval_count"] == nil)
        let details = try #require(json["p_details"] as? [String: Any])
        #expect(details["destination_account_id"] as? String == "essentials")
        #expect(Set(details.keys)
            == [
                "goal_id", "destination_account_id", "allowance_member_id", "management_url",
                "foreign_currency", "foreign_amount_cents",
            ])
        #expect(details["goal_id"] is NSNull)
        #expect(details["allowance_member_id"] is NSNull)
        #expect(details["management_url"] is NSNull)
    }

    /// The value `input` writes for `retired_on`: absent when unstated, else the day or `null`.
    private func retiredOn(_ input: BudgetLineInput?) throws -> Any? {
        let data = try JSONEncoder().encode(try #require(input))
        return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])["retired_on"]
    }

    @Test func aTemporaryItemNeedsAnEndOnOrAfterItsFirstDay() throws {
        var form = BudgetLineFormState(defaultGroup: .temporary, today: "2026-11-25")
        form.name = "Car rego"
        form.amount = "40"
        #expect(form.isTemporary && !form.canSubmit)
        form.endsOn = "2026-11-24"
        #expect(!form.canSubmit)
        form.endsOn = "2026-11-25"
        #expect(try retiredOn(form.input) as? String == "2026-11-26")
        form.startsOn = "2027-01-01"
        #expect(!form.canSubmit)
        form.endsOn = "2027-02-28"
        #expect(try retiredOn(form.input) as? String == "2027-03-01")
    }

    @Test func onlyAMoveInOrOutOfTemporaryStatesAnEnd() throws {
        var needs = BudgetLineFormState(initial: try line(startsOn: "2026-01-01"), today: "2026-11-25")
        #expect(try retiredOn(needs.input) == nil)
        needs.setGroup(.temporary)
        #expect(!needs.canSubmit)
        needs.endsOn = "2026-12-31"
        #expect(try retiredOn(needs.input) as? String == "2027-01-01")

        let course = try line(group: "temporary", startsOn: "2026-01-01", retiredOn: "2027-04-01")
        var temporary = BudgetLineFormState(initial: course, today: "2026-11-25")
        #expect(temporary.endsOn == "2027-03-31")
        #expect(try retiredOn(temporary.input) as? String == "2027-04-01")
        temporary.setGroup(.wants)
        #expect(try retiredOn(temporary.input) is NSNull)
    }

    @Test func aTemporaryItemStopsOrChangesOnlyWithinItsRun() throws {
        let course = try line(group: "temporary", startsOn: "2026-01-01", retiredOn: "2027-04-01")
        #expect(course.isOpen(on: "2027-03-31") && !course.isOpen(on: "2027-04-01"))
        #expect(try !line(startsOn: "2026-01-01", retiredOn: "2027-04-01").isOpen(on: "2026-11-25"))

        var form = BudgetLineFormState(initial: course, today: "2026-11-25")
        #expect(form.canChangeFrom)
        form.changeFrom = "2027-04-01"
        form.endsOn = "2027-06-30"
        #expect(form.changeFromError == BudgetLifespanCopy.changeAfterEnd && !form.canSubmit)
        form.changeFrom = "2027-01-01"
        let params = BudgetLineChangeParams(
            budgetLineID: "b1", changeOn: "2027-01-01", input: try #require(form.input))
        let json = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(params)) as? [String: Any])
        #expect((json["p_details"] as? [String: Any])?["retired_on"] as? String == "2027-07-01")

        var stop = BudgetLineRetireFormState(
            line: course, today: "2026-11-25", isDefault: { _ in false }, defaultCandidates: { _ in [] })
        #expect(stop.canSubmit)
        stop.retireOn = "2027-04-01"
        #expect(stop.dayError == BudgetLifespanCopy.changeAfterEnd && !stop.canSubmit)
    }

    @Test func aTemporaryItemShowsItsLastDayAndCanBeTheDefaultUntilThen() throws {
        var rows = BudgetRows()
        rows.budgetLines = [
            try line(group: "temporary", startsOn: "2026-01-01", retiredOn: "2026-12-01"),
            try line(id: "b2", startsOn: "2026-01-01"),
        ]
        let overview = BudgetOverview(
            lines: [
                .init(fortnightlyCents: 100_00, annualCents: 2_600_00),
                .init(fortnightlyCents: 100_00, annualCents: 2_600_00),
            ],
            groups: .init(needs: 0, wants: 0, discretionary: 0, savings: 0, investments: 0),
            allowances: [])
        let instant = ISO8601DateFormatter().date(from: "2026-11-25T02:00:00Z")!
        let content = BudgetContent(
            rows: rows, overview: overview, currentMemberID: nil, now: instant)
        let current = BudgetPresentation(content: content)
        let temporary = try #require(current.groups.first { $0.group == .temporary }?.lines.first)
        #expect(temporary.subtitle == "Fortnightly · Ends 30 Nov 2026")
        #expect(temporary.lifespanNote == nil)
        #expect(current.defaultCandidates(replacing: "b2", on: "2026-11-30").map(\.id) == ["b1"])
        #expect(current.defaultCandidates(replacing: "b2", on: "2026-12-01").isEmpty)

        #expect(temporary.canStop)
        rows.budgetLines[1] = try line(id: "b2", startsOn: "2026-01-01", retiredOn: "2026-12-01")
        let ending = BudgetPresentation(
            content: BudgetContent(
                rows: rows, overview: overview, currentMemberID: nil, now: instant))
        let needs = try #require(ending.groups.first { $0.group == .needs }?.lines.first)
        #expect(needs.subtitle.hasSuffix("Ends 30 Nov 2026"))
        #expect(!needs.canStop && needs.canKeep)
        rows.budgetLines[0] = try line(
            id: "next", startsOn: "2026-12-01", replacesId: "b2", amountCents: 120_00)
        let replaced = BudgetPresentation(
            content: BudgetContent(
                rows: rows, overview: overview, currentMemberID: nil, now: instant))
        let changing = replaced.groups.flatMap(\.lines)
        #expect(changing.map(\.id) == ["b2"])
        #expect(changing.first?.subtitle == "Fortnightly · From 1 Dec 2026: $120.00 fortnightly")
        #expect(changing.first?.canKeep == true && changing.first?.canStop == false)
        var form = BudgetLineFormState(
            initial: replaced.upcomingChange(to: "b2"), changing: replaced.line(id: "b2"),
            today: "2026-11-25")
        #expect(form.changeFrom == "2026-12-01" && form.canSubmit && !form.canChangeFrom)
        form.changeFrom = "2026-01-01"
        #expect(form.changeFromError == BudgetLifespanCopy.changeBeforeStart)

        let earlier = BudgetPresentation(
            content: content,
            viewing: SpendPeriod(periodStart: "2026-11-19", periodEnd: "2026-12-02"))
        #expect(
            earlier.groups.first { $0.group == .temporary }?.lines.first?.lifespanNote
                == "Ended 30 Nov 2026")
    }

    @Test func stoppingTheDefaultNeedsTheItemThatTakesOver() throws {
        var form = BudgetLineRetireFormState(
            line: try line(startsOn: "2026-01-01"), today: "2026-11-25",
            isDefault: { $0 >= "2026-01-01" }, defaultCandidates: { _ in [("b2", "Fun money")] })
        #expect(form.needsNewDefault)
        #expect(!form.canSubmit)
        form.newDefaultLineId = "b2"
        #expect(form.retirement == BudgetLineRetirement(retireOn: "2026-11-25", newDefaultLineId: "b2"))
        form.retireOn = "2026-01-01"
        #expect(!form.canSubmit)
    }

    @Test func theDefaultInForceIsReadFromItsDatedRows() {
        var rows = BudgetRows()
        rows.defaultLines = [
            HouseholdDefaultBudgetLine(
                budgetLineId: "old", createdAt: "", householdId: "h1", validFrom: "2026-01-01"),
            HouseholdDefaultBudgetLine(
                budgetLineId: "new", createdAt: "", householdId: "h1", validFrom: "2026-10-01"),
        ]
        #expect(rows.isDefault("old", from: "2026-09-30"))
        #expect(!rows.isDefault("old", from: "2026-10-01"))
        #expect(rows.isDefault("new", from: "2026-09-30"))
    }

    @Test func paySplitsReadABrisbaneHouseholdsLinesOnItsOwnDay() throws {
        var rows = SplitsRows()
        rows.households = [
            Household(
                createdAt: "2026-01-01T00:00:00Z", id: "h1", inviteCode: nil,
                inviteCodeExpiresAt: nil, name: "Home", payAccountId: nil,
                timezone: "Australia/Brisbane", updatedAt: "2026-01-01T00:00:00Z")
        ]
        rows.budgetLines = [
            try line(id: "starts", startsOn: "2026-12-01"),
            try line(id: "retires", startsOn: "2026-01-01", retiredOn: "2026-12-01"),
        ]
        let active = { (instant: String) in
            rows.budgetLines.active(on: rows.today(at: ISO8601DateFormatter().date(from: instant)!))
                .map(\.id)
        }
        // 12:30am on 1 December in Brisbane.
        #expect(active("2026-11-30T14:30:00Z") == ["starts"])
        // 11:30pm on 30 November in Brisbane, already 1 December in Sydney.
        #expect(active("2026-11-30T13:30:00Z") == ["retires"])
    }

    private static func household(_ timezone: String) -> Household {
        Household(
            createdAt: "2026-01-01T00:00:00Z", id: "h1", inviteCode: nil, inviteCodeExpiresAt: nil,
            name: "Home", payAccountId: nil, timezone: timezone, updatedAt: "2026-01-01T00:00:00Z")
    }

    @Test func everyScreenReadsTodayInTheHouseholdsTimezone() {
        // 11:30pm on 30 November in Perth, already 1 December in Sydney.
        let instant = ISO8601DateFormatter().date(from: "2026-11-30T15:30:00Z")!
        let perth = [Self.household("Australia/Perth")]
        let sydney = [Self.household("Australia/Sydney")]

        var budget = BudgetRows()
        budget.households = perth
        #expect(budget.input(now: instant).today == "2026-11-30")
        budget.households = sydney
        #expect(budget.input(now: instant).today == "2026-12-01")

        var summary = SummaryRows()
        summary.households = perth
        #expect(summary.input(now: instant).bundle.timeZone == "Australia/Perth")

        var netWorth = NetWorthRows()
        netWorth.households = sydney
        #expect(netWorth.input(horizon: .fiveYears, now: instant).timeZone == "Australia/Sydney")

        #expect(GoalsRows(households: sydney).timeZone.identifier == "Australia/Sydney")
        #expect(InflowsRows(households: perth).timeZone.identifier == "Australia/Perth")
    }
}

/// The Budget screen viewing an earlier fortnight: the items in the plan then,
/// their own figures, and stopped versions read-only.
@Suite struct BudgetViewedFortnightTests {
    private static func line(
        _ id: String, _ name: String, amountCents: Int, startsOn: String?, retiredOn: String? = nil
    ) -> BudgetLine {
        BudgetLine(
            allowanceMemberId: nil, amountCents: amountCents, breakdownId: nil,
            createdAt: "2026-01-01T00:00:00Z", destinationAccountId: nil, frequency: .weekly,
            giftRecipientMemberId: nil, goalId: nil, householdId: "h", id: id, intervalCount: nil,
            isGiftLine: false, lineGroup: .needs, managementUrl: nil, name: name, retiredOn: retiredOn,
            startsOn: startsOn, updatedAt: "2026-01-01T00:00:00Z")
    }

    /// Rent at $700 a week, changed to $720 from 29 Jan, changed again from
    /// 4 Sep, and stopped from 18 Nov; groceries throughout; a gym from 10 Dec.
    private static let content: BudgetContent = {
        var rows = BudgetRows()
        rows.budgetLines = [
            line("r1", "Rent", amountCents: 700_00, startsOn: "2026-01-01", retiredOn: "2026-01-29"),
            line("r2", "Rent", amountCents: 720_00, startsOn: "2026-01-29", retiredOn: "2026-09-04"),
            line("r3", "Rent", amountCents: 720_00, startsOn: "2026-09-04", retiredOn: "2026-11-18"),
            line("g", "Groceries", amountCents: 150_00, startsOn: nil),
            line("n", "Gym", amountCents: 20_00, startsOn: "2026-12-10"),
        ]
        let amounts = { (fortnightly: Int64) in
            BudgetSummary.Amounts(fortnightlyCents: fortnightly, annualCents: fortnightly * 26)
        }
        let overview = BudgetOverview(
            lines: [amounts(1400_00), amounts(1440_00), amounts(1440_00), amounts(300_00), amounts(40_00)],
            groups: .init(needs: 300_00, wants: 0, discretionary: 0, savings: 0, investments: 0),
            allowances: [])
        // Midday UTC on 2 December 2026.
        return BudgetContent(
            rows: rows, overview: overview, currentMemberID: nil,
            now: Date(timeIntervalSince1970: 1_796_212_800))
    }()

    private func needs(_ start: String? = nil, _ end: String? = nil) -> BudgetGroupSection {
        let viewing = start.map { SpendPeriod(periodStart: $0, periodEnd: end!) }
        return BudgetPresentation(content: Self.content, viewing: viewing).groups[0]
    }

    @Test func aLineOverlapsAFortnightItWasInThePlanForAnyDayOf() {
        let fortnight = SpendPeriod(periodStart: "2026-01-22", periodEnd: "2026-02-04")
        let rent = Self.line("r", "Rent", amountCents: 0, startsOn: "2026-01-01", retiredOn: "2026-01-29")
        #expect(rent.overlaps(fortnight))
        #expect(rent.activeShare(of: fortnight) == 0.5)
        #expect(!rent.overlaps(SpendPeriod(periodStart: "2026-01-29", periodEnd: "2026-02-11")))
        #expect(rent.overlaps(SpendPeriod(periodStart: "2026-01-28", periodEnd: "2026-02-10")))
        #expect(!Self.line("n", "Gym", amountCents: 0, startsOn: "2026-02-05").overlaps(fortnight))
        #expect(Self.line("g", "Groceries", amountCents: 0, startsOn: nil).activeShare(of: fortnight) == 1)
    }

    @Test func todaysFortnightListsLiveAndUpcomingLinesWithTheEngineSubtotal() {
        let section = needs()
        #expect(section.lines.map(\.id) == ["g", "n"])
        #expect(section.subtotalCents == 300_00)
        #expect(section.lines[1].subtitle == "Weekly · Starts 10 Dec 2026")
        #expect(section.lines.map(\.lifespanNote) == [nil, "Starts 10 Dec 2026"])
    }

    @Test func anEarlierFortnightListsTheVersionInThePlanThen() {
        let february = needs("2026-02-05", "2026-02-18")
        #expect(february.lines.map(\.id) == ["r2", "g"])
        #expect(february.subtotalCents == 1740_00)
        #expect(february.lines.allSatisfy { $0.startedOn == nil && $0.stoppedOn == nil })

        #expect(needs("2026-01-01", "2026-01-14").lines.map(\.id) == ["r1", "g"])
        #expect(needs("2026-10-01", "2026-10-14").lines.map(\.id) == ["r3", "g"])
        #expect(needs("2026-11-19", "2026-12-02").lines.map(\.id) == ["g"])
    }

    @Test func aChangeoverFortnightTotalsEachVersionOverItsOwnDays() {
        let changeover = needs("2026-01-22", "2026-02-04")
        #expect(changeover.lines.map(\.id) == ["r1", "r2", "g"])
        // Seven days of each: $700.00 + $720.00, and groceries in full.
        #expect(changeover.subtotalCents == 1720_00)
        #expect(changeover.lines[0].subtitle == "Weekly · Stopped 29 Jan 2026")
        #expect(changeover.lines[1].subtitle == "Weekly · Started 29 Jan 2026")
    }

    @Test func onlyLinesLiveTodayAreLive() {
        let november = needs("2026-11-12", "2026-11-25")
        #expect(november.lines.map(\.id) == ["r3", "g"])
        #expect(november.lines.map(\.isLive) == [false, true])
        // Six of fourteen days of $1,440.00, and groceries in full.
        #expect(november.subtotalCents == 617_14 + 300_00)
        #expect(november.lines[0].stoppedOn == "2026-11-18")
    }

    @Test func anEarlierCalendarMonthTotalsMonthlyPlansOverTheirShareOfIt() throws {
        let november = SpendPeriod(periodStart: "2026-11-01", periodEnd: "2026-11-30")
        let presentation = BudgetPresentation(
            content: Self.content, period: .monthly, range: .calendarMonth, viewing: november)
        let section = presentation.groups[0]
        #expect(section.lines.map(\.id) == ["r3", "g"])
        #expect(section.period == .monthly)
        // Seventeen of thirty days of $3,120.00, and $650.00 of groceries.
        #expect(section.subtotalCents == 1768_00 + 650_00)
        #expect(
            presentation.emptyText(presentation.groups[1]) == "No wants items that calendar month.")

        var spend = BudgetSpend(
            periods: BudgetSpendPeriods(.calendarMonth, shown: november, today: "2026-12-02"))
        spend.byPeriod[november] = TargetSpend(rows: [])
        let actual = BudgetSpendPresentation(
            presentation: presentation, spend: spend, isCurrent: false)
        #expect(try #require(actual.line(id: "r3")).period == "Nov 2026 · $0.00 of $1,768.00")
    }

    @Test func anItemsPlanInAnEarlierFortnightIsItsShareOfIt() throws {
        let fortnight = SpendPeriod(periodStart: "2026-01-22", periodEnd: "2026-02-04")
        var spend = BudgetSpend(periods: BudgetSpendPeriods(.payCycle, shown: fortnight, today: "2026-12-02"))
        spend.byPeriod[fortnight] = TargetSpend(rows: [])
        let presentation = BudgetSpendPresentation(
            presentation: BudgetPresentation(content: Self.content, viewing: fortnight), spend: spend,
            isCurrent: false)
        #expect(try #require(presentation.line(id: "r1")).period == "That fortnight · $0.00 of $700.00")
        #expect(try #require(presentation.line(id: "g")).period == "That fortnight · $0.00 of $300.00")
    }
}
