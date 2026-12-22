import Foundation
import Testing

@testable import Nest

/// A stubbed Supabase: each path's body by its last component, a set failing with a 500.
private final class Server: @unchecked Sendable {
    private let lock = NSLock()
    var bodies: [String: String] = [:]
    /// `actual_spend_by_target`'s body by the period's first day; `bodies` otherwise.
    var spendByStart: [String: String] = [:]
    var failing: Set<String> = []
    private var recorded: [URLRequest] = []
    var requests: [URLRequest] { lock.withLock { recorded } }

    func data(directory: URL = FileManager.default.temporaryDirectory
        .appendingPathComponent("ActualSpendTests-\(UUID().uuidString)", isDirectory: true)
    ) -> NestData {
        NestData(
            api: SupabaseAPI(
                baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a",
                accessToken: { "t" },
                send: { request in
                    let name = request.url!.path.split(separator: "/").last.map(String.init) ?? ""
                    let (body, failed) = self.lock.withLock {
                        self.recorded.append(request)
                        let start = Self.start(of: request)
                        let body = start.flatMap { self.spendByStart[$0] } ?? self.bodies[name] ?? "[]"
                        return (body, self.failing.contains(name))
                    }
                    return (
                        Data((failed ? "{}" : body).utf8),
                        HTTPURLResponse(
                            url: request.url!, statusCode: failed ? 500 : 200, httpVersion: nil,
                            headerFields: nil)!)
                }),
            cache: RowCache(directory: directory), userID: { "u" })
    }

    private static func start(of request: URLRequest) -> String? {
        guard request.url?.lastPathComponent == SpendReads.byTarget, let body = request.httpBody,
            let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any]
        else { return nil }
        return json["p_start"] as? String
    }

    /// The `p_start`..`p_end` of every `actual_spend_by_target` read.
    var spendRanges: Set<SpendPeriod> {
        Set(
            requests.filter { $0.url?.lastPathComponent == SpendReads.byTarget }.compactMap { request in
                guard let body = request.httpBody,
                    let json = try? JSONSerialization.jsonObject(with: body) as? [String: String],
                    let start = json["p_start"], let end = json["p_end"]
                else { return nil }
                return SpendPeriod(periodStart: start, periodEnd: end)
            })
    }

    func body(of path: String, method: String) -> String? {
        requests.last { $0.url?.path == path && $0.httpMethod == method }
            .map { String(decoding: $0.httpBody ?? Data(), as: UTF8.self) }
    }
}

private let salary = """
    [{"id":"i1","household_id":"h","member_id":"m1","name":"Pay","type":"salary",\
    "amount_cents":100000,"schedule":"annual","interval_count":null,"pay_schedule":"fortnightly",\
    "pay_interval_count":null,"pay_anchor_date":"2026-07-09","paid_on":null,"starts_on":null,\
    "ends_on":null,"taxable":true,"attracts_super":true,"arrives_every_pay_period":true,\
    "hourly_rate_cents":null,"hours_per_period":null,"is_joint":false,"member_split_percent":null,\
    "one_off_tax_treatment":null,"years_of_service":null,\
    "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]
    """


/// `actual_spend_by_target` rows: each tuple a target's spend of one status.
private func spendRows(_ rows: [(kind: String, line: String?, member: String?, status: String, cents: Int)])
    -> String
{
    func value(_ s: String?) -> String { s.map { "\"\($0)\"" } ?? "null" }
    return "["
        + rows.map {
            """
            {"target_kind":"\($0.kind)","budget_line_id":\(value($0.line)),\
            "allowance_member_id":\(value($0.member)),"status":"\($0.status)",\
            "spent_cents":\($0.cents),"transaction_count":1}
            """
        }.joined(separator: ",") + "]"
}

private let fortnight = SpendPeriod(periodStart: "2026-11-12", periodEnd: "2026-11-25")

@MainActor
@Suite struct ActualSpendViewModelTests {
    /// 2026-11-23T01:00:00Z, the 23rd in Australia and in UTC.
    nonisolated private static let now = Date(timeIntervalSince1970: 1_795_395_600)

    private func model(
        _ server: Server, data: NestData? = nil, offsets: OffsetLog = OffsetLog(),
        now: Date = Self.now
    ) -> ActualSpendViewModel {
        ActualSpendViewModel(
            data: data ?? server.data(),
            place: { input in
                offsets.record(input)
                let period =
                    input.offset == 0
                    ? fortnight : SpendPeriod(periodStart: "2026-10-29", periodEnd: "2026-11-11")
                return PayCyclePeriod(
                    periodStart: period.periodStart, periodEnd: period.periodEnd,
                    cadence: .fortnightly, turn: period)
            },
            now: { now }, periods: ViewPeriodStore())
    }

    final class OffsetLog: @unchecked Sendable {
        private let lock = NSLock()
        private var inputs: [PayCyclePeriodInput] = []
        func record(_ input: PayCyclePeriodInput) { lock.withLock { inputs.append(input) } }
        var last: PayCyclePeriodInput? { lock.withLock { inputs.last } }
    }

    @Test func readsEachTargetsSpendOverTheFortnightMonthQuarterYearAndYearToDate() async throws {
        let server = Server()
        server.bodies["inflows"] = salary
        server.spendByStart["2026-11-12"] = spendRows([
            ("budget_line", "b1", nil, "settled", 200_00), ("budget_line", "b1", nil, "pending", 15_00),
            ("not_budgeted", nil, nil, "settled", 45_10),
        ])
        server.spendByStart["2026-10-01"] = spendRows([("budget_line", "b2", nil, "settled", 550_00)])
        let offsets = OffsetLog()
        let model = model(server, offsets: offsets)

        await model.load()

        let input = try #require(offsets.last)
        #expect(input.today == "2026-11-23")
        #expect(input.offset == 0)
        #expect(input.inflows.map(\.payAnchorDate) == ["2026-07-09"])
        #expect(model.period == fortnight)
        #expect(model.error == nil)
        #expect(
            server.spendRanges == [
                fortnight,
                SpendPeriod(periodStart: "2026-11-01", periodEnd: "2026-11-30"),
                SpendPeriod(periodStart: "2026-10-01", periodEnd: "2026-12-31"),
                SpendPeriod(periodStart: "2026-07-01", periodEnd: "2027-06-30"),
                SpendPeriod(periodStart: "2026-07-01", periodEnd: "2026-11-23"),
            ])
        let spend = try #require(model.spend)
        #expect(
            spend.spend(.payCycle)?[.budgetLine("b1")]
                == SpendTotals(settledCents: 200_00, pendingCents: 15_00))
        #expect(spend.spend(.payCycle)?[.notBudgeted].totalCents == 45_10)
        #expect(spend.spend(.quarter)?[.budgetLine("b2")].settledCents == 550_00)
        #expect(spend.spend(.month)?[.budgetLine("b1")] == SpendTotals())
    }

    @Test func stepsBackButNeverPastTheCurrentFortnight() async {
        let server = Server()
        let offsets = OffsetLog()
        let model = model(server, offsets: offsets)
        #expect(model.isCurrent)
        model.next()
        #expect(model.offset == 0)
        model.previous()
        #expect(!model.isCurrent)
        await model.load()
        #expect(offsets.last?.offset == -1)
        #expect(model.period?.periodStart == "2026-10-29")
        // An earlier fortnight's month and year are the ones holding its last day.
        #expect(model.spend?.periods.month == SpendPeriod(periodStart: "2026-11-01", periodEnd: "2026-11-30"))
        #expect(model.spend?.periods.yearToDate.periodEnd == "2026-11-11")
        model.next()
        model.next()
        #expect(model.offset == 0)
    }

    @Test func aCalendarMonthRunsFirstToLastAndStepsByMonth() async {
        let server = Server()
        let offsets = OffsetLog()
        // 2027-01-30T01:00:00Z.
        let model = model(server, offsets: offsets, now: Date(timeIntervalSince1970: 1_801_270_800))
        model.range = .calendarMonth
        #expect(model.planPeriod == .monthly)
        await model.load()
        #expect(offsets.last == nil)
        #expect(model.period == SpendPeriod(periodStart: "2027-01-01", periodEnd: "2027-01-31"))
        #expect(model.viewing == nil)
        #expect(model.spend?.periods.yearToDate.periodEnd == "2027-01-30")

        model.previous()
        await model.load()
        #expect(model.viewing == SpendPeriod(periodStart: "2026-12-01", periodEnd: "2026-12-31"))
        #expect(model.spend?.periods.quarter.periodStart == "2026-10-01")
        model.previous()
        await model.load()
        #expect(model.period == SpendPeriod(periodStart: "2026-11-01", periodEnd: "2026-11-30"))
    }

    @Test func eachRangeKeepsItsPlaceAndNeverShowsTheOthersSpend() async {
        let model = model(Server())
        model.previous()
        await model.load()
        let before = model.request
        model.range = .calendarMonth
        #expect(model.request != before)
        #expect(model.isCurrent)
        #expect(model.spend == nil && model.period == nil)
        model.range = .payCycle
        #expect(model.offset == -1)
        #expect(model.period?.periodStart == "2026-10-29")
    }

    @Test func aFailedSpendReadReportsTheErrorAndKeepsThePeriod() async {
        let server = Server()
        server.failing = [SpendReads.byTarget]
        let model = model(server)
        await model.load()
        #expect(model.period != nil)
        #expect(model.spend?.spend(.payCycle) == nil)
        #expect(model.error?.code == .server)
    }

    @Test func aFailedRefreshKeepsTheCachedSpend() async {
        let server = Server()
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("ActualSpendTests-\(UUID().uuidString)", isDirectory: true)
        server.bodies[SpendReads.byTarget] = spendRows([("budget_line", "b1", nil, "settled", 8_00)])
        await model(server, data: server.data(directory: directory)).load()

        server.failing = [SpendReads.byTarget]
        let model = model(server, data: server.data(directory: directory))
        await model.load()
        #expect(model.spend?.spend(.payCycle)?[.budgetLine("b1")].settledCents == 8_00)
        #expect(model.error?.code == .server)
    }

    @Test func refreshingChangesTheRequest() {
        let model = model(Server())
        let before = model.request
        model.refresh()
        #expect(model.request != before)
    }
}

@Suite struct SpendWindowTests {
    @Test func comparesEachCadenceOverTheShortestPeriodHoldingAWholeTurn() {
        #expect(SpendWindow(.weekly, interval: nil, payCycle: .fortnightly) == .payCycle)
        #expect(SpendWindow(.fortnightly, interval: nil, payCycle: .fortnightly) == .payCycle)
        #expect(SpendWindow(.monthly, interval: nil, payCycle: .fortnightly) == .month)
        #expect(SpendWindow(.quarterly, interval: nil, payCycle: .fortnightly) == .quarter)
        #expect(SpendWindow(.biannual, interval: nil, payCycle: .fortnightly) == .year)
        #expect(SpendWindow(.annual, interval: nil, payCycle: .fortnightly) == .year)
        #expect(SpendWindow(.everyNWeeks, interval: 2, payCycle: .fortnightly) == .payCycle)
        #expect(SpendWindow(.everyNWeeks, interval: 4, payCycle: .fortnightly) == .month)
        #expect(SpendWindow(.everyNWeeks, interval: 8, payCycle: .fortnightly) == .quarter)
        #expect(SpendWindow(.everyNWeeks, interval: 26, payCycle: .fortnightly) == .year)
        #expect(SpendWindow(.everyNMonths, interval: 1, payCycle: .fortnightly) == .month)
        #expect(SpendWindow(.everyNMonths, interval: 3, payCycle: .fortnightly) == .quarter)
        #expect(SpendWindow(.everyNMonths, interval: 6, payCycle: .fortnightly) == .year)
    }

    @Test func aCalendarMonthComparesShorterCadencesOverTheMonth() {
        #expect(SpendWindow.payCycle.within(.calendarMonth) == .month)
        #expect(SpendWindow.payCycle.within(.payCycle) == .payCycle)
        for window in [SpendWindow.month, .quarter, .year] {
            #expect(window.within(.calendarMonth) == window)
        }
    }

    @Test func plansTheFortnightlyFigureOrAShareOfTheYear() {
        let amounts = BudgetSummary.Amounts(fortnightlyCents: 230_77, annualCents: 6000_00)
        let periods = BudgetSpendPeriods(.payCycle, shown: fortnight, today: "2026-11-23")
        #expect(SpendWindow.payCycle.plannedCents(amounts, over: periods) == 230_77)
        #expect(SpendWindow.month.plannedCents(amounts, over: periods) == 500_00)
        #expect(SpendWindow.quarter.plannedCents(amounts, over: periods) == 1500_00)
        #expect(SpendWindow.year.plannedCents(amounts, over: periods) == 6000_00)
    }
}

@Suite struct BudgetSpendPeriodsTests {
    private let periods = BudgetSpendPeriods(.payCycle, shown: fortnight, today: "2026-11-23")

    @Test func placesTheMonthQuarterAndFinancialYearHoldingToday() {
        #expect(periods.reference == "2026-11-23")
        #expect(periods.month == SpendPeriod(periodStart: "2026-11-01", periodEnd: "2026-11-30"))
        #expect(periods.quarter == SpendPeriod(periodStart: "2026-10-01", periodEnd: "2026-12-31"))
        #expect(periods.year == SpendPeriod(periodStart: "2026-07-01", periodEnd: "2027-06-30"))
        #expect(periods.yearToDate == SpendPeriod(periodStart: "2026-07-01", periodEnd: "2026-11-23"))
        #expect(periods.yearLabel == "FY2027")
        #expect(periods.all.count == 5)
    }

    @Test func calendarMonthsCoverMonthEndsLeapDaysAndYearBoundaries() {
        func month(_ today: String, _ offset: Int) -> [String] {
            let period = BudgetSpendPeriods.calendarMonth(today: today, offset: offset)
            return [period.periodStart, period.periodEnd]
        }
        #expect(month("2026-12-31", 0) == ["2026-12-01", "2026-12-31"])
        #expect(month("2027-01-31", -1) == ["2026-12-01", "2026-12-31"])
        #expect(month("2027-03-31", -1) == ["2027-02-01", "2027-02-28"])
        #expect(month("2028-03-31", -1) == ["2028-02-01", "2028-02-29"])
        #expect(month("2027-01-15", -13) == ["2025-12-01", "2025-12-31"])
    }

    @Test func aFinancialYearRunsJulyToJune() {
        #expect(BudgetSpendPeriods.financialYearStart(of: "2026-06-30") == "2025-07-01")
        #expect(BudgetSpendPeriods.financialYearStart(of: "2026-07-01") == "2026-07-01")
        let february = BudgetSpendPeriods(
            .payCycle, shown: SpendPeriod(periodStart: "2028-02-17", periodEnd: "2028-03-01"), today: "2028-03-10")
        #expect(february.month == SpendPeriod(periodStart: "2028-03-01", periodEnd: "2028-03-31"))
        #expect(february.quarter == SpendPeriod(periodStart: "2028-01-01", periodEnd: "2028-03-31"))
    }

    @Test func accruesTheYearsShareOfDaysRunFromAnyLaterStart() {
        // 146 of 365 days run.
        #expect(periods.accruedCents(annualCents: 3650_00, startsOn: nil, retiredOn: nil) == 1460_00)
        #expect(periods.accruedCents(annualCents: 3650_00, startsOn: "2025-01-01", retiredOn: nil) == 1460_00)
        // 2026-11-14 through 2026-11-23: 10 days.
        #expect(periods.accruedCents(annualCents: 3650_00, startsOn: "2026-11-14", retiredOn: nil) == 100_00)
        #expect(periods.accruedCents(annualCents: 3650_00, startsOn: "2026-12-01", retiredOn: nil) == 0)
    }

    @Test func stopsAccruingOnTheDayAnItemRetires() {
        // 2026-07-01 through 2026-09-30, the day before it retired: 92 days.
        #expect(periods.accruedCents(annualCents: 3650_00, startsOn: nil, retiredOn: "2026-10-01") == 920_00)
        // 2026-11-14 through 2026-11-19: 6 days.
        #expect(
            periods.accruedCents(annualCents: 3650_00, startsOn: "2026-11-14", retiredOn: "2026-11-20") == 60_00)
        // Retiring after `reference` leaves the year to date untouched.
        #expect(periods.accruedCents(annualCents: 3650_00, startsOn: nil, retiredOn: "2026-12-01") == 1460_00)
        // Retired before the financial year began.
        #expect(periods.accruedCents(annualCents: 3650_00, startsOn: nil, retiredOn: "2026-07-01") == 0)
    }
}

@Suite struct BudgetSpendPresentationTests {
    private static func line(
        _ id: String, _ name: String, _ group: BudgetGroup, _ frequency: Frequency,
        allowance: String? = nil, startsOn: String? = nil
    ) -> BudgetLine {
        BudgetLine(
            allowanceMemberId: allowance, amountCents: 0, breakdownId: nil,
            createdAt: "2026-01-01T00:00:00Z", destinationAccountId: nil, frequency: frequency,
            giftRecipientMemberId: nil, goalId: nil, householdId: "h", id: id, intervalCount: nil,
            isGiftLine: false, lineGroup: group, managementUrl: nil, name: name, retiredOn: nil,
            startsOn: startsOn, updatedAt: "2026-01-01T00:00:00Z")
    }

    private static let presentation: BudgetPresentation = {
        var rows = BudgetRows()
        rows.budgetLines = [
            line("g", "Groceries", .needs, .weekly),
            line("r", "Rates", .needs, .quarterly),
            line("c", "Coffee", .discretionary, .monthly, allowance: "m1"),
            line("n", "New gym", .wants, .monthly, startsOn: "2026-12-01"),
        ]
        rows.memberAllowances = [
            MemberAllowance(
                amountCents: 100_00, createdAt: "", destinationAccountId: nil, frequency: .fortnightly,
                householdId: "h", id: "a1", intervalCount: nil, memberId: "m1", updatedAt: "")
        ]
        let amounts = { (fortnightly: Int64, annual: Int64) in
            BudgetSummary.Amounts(fortnightlyCents: fortnightly, annualCents: annual)
        }
        let allowance = BudgetSummary.Allowance(
            memberId: "m1", allowance: amounts(100_00, 2600_00), drawn: amounts(0, 0),
            remaining: amounts(0, 0))
        let overview = BudgetOverview(
            lines: [amounts(300_00, 7800_00), amounts(92_31, 2400_00), amounts(9_23, 240_00), amounts(0, 0)],
            groups: .init(needs: 392_31, wants: 0, discretionary: 100_00, savings: 0, investments: 0),
            allowances: [allowance], temporaryActive: [])
        return BudgetPresentation(
            content: BudgetContent(
                rows: rows, overview: overview, currentMemberID: "m1",
                now: Date(timeIntervalSince1970: 1_795_395_600)))
    }()

    private static func spend() -> BudgetSpend {
        let periods = BudgetSpendPeriods(.payCycle, shown: fortnight, today: "2026-11-23")
        func target(_ pairs: [(SpendTarget, Int64, Int64)]) -> TargetSpend {
            TargetSpend(
                rows: pairs.flatMap { target, settled, pending in
                    [("settled", settled), ("pending", pending)].map {
                        TargetSpendRow(
                            targetKind: target.kind, budgetLineId: target.budgetLineId,
                            allowanceMemberId: target.allowanceMemberId, status: $0.0, spentCents: $0.1,
                            transactionCount: 1)
                    }
                })
        }
        var spend = BudgetSpend(periods: periods)
        spend.byPeriod[periods.shown] = target([
            (.budgetLine("g"), 200_00, 15_00), (.budgetLine("r"), 0, 0), (.budgetLine("c"), 20_00, 0),
            (.allowance("m1"), 30_00, 0), (.notBudgeted, 45_10, 0),
        ])
        spend.byPeriod[periods.quarter] = target([(.budgetLine("r"), 650_00, 0)])
        spend.byPeriod[periods.yearToDate] = target([
            (.budgetLine("g"), 2000_00, 0), (.budgetLine("r"), 650_00, 0), (.allowance("m1"), 1000_00, 0),
        ])
        return spend
    }

    private let presentation = BudgetSpendPresentation(
        presentation: Self.presentation, spend: Self.spend(), isCurrent: true)

    @Test func comparesAnItemWithItsOwnWindowAndTheYearToDate() throws {
        let groceries = try #require(presentation.line(id: "g"))
        #expect(groceries.period == "This fortnight · $215.00 of $300.00 (incl. $15.00 pending)")
        #expect(groceries.remaining == "$85.00 left")
        #expect(groceries.sign == .positive)
        // 146 of 365 days of $7,800.00.
        #expect(groceries.toDate == "FY2027 to date · $2,000.00 of $3,120.00")
        #expect(groceries.toDateRemaining == "$1,120.00 under")

        let rates = try #require(presentation.line(id: "r"))
        #expect(rates.period == "Oct – Dec 2026 · $650.00 of $600.00")
        #expect(rates.remaining == "$50.00 over")
        #expect(rates.sign == .negative)
    }

    @Test func showsNothingForAnItemNotYetStartedOrAWindowNotYetRead() {
        #expect(presentation.line(id: "n") == nil)
        // Coffee is monthly, and the month has not been read.
        #expect(presentation.line(id: "c") == nil)
        #expect(presentation.line(id: "missing") == nil)
    }

    @Test func anAllowanceCountsItsOwnSpendAndItsDrawnItems() throws {
        let allowance = try #require(presentation.allowance(of: "m1"))
        #expect(allowance.period == "This fortnight · $50.00 of $100.00")
        #expect(allowance.remaining == "$50.00 left")
    }

    @Test func aGroupSumsItsItemsAndDiscretionaryItsAllowances() throws {
        let needs = try #require(
            presentation.group(BudgetGroupSection(group: .needs, subtotalCents: 392_31, lines: [])))
        #expect(needs.spent == "$215.00 spent (incl. $15.00 pending)")
        #expect(needs.remaining == "$177.31 left")
        let discretionary = try #require(
            presentation.group(BudgetGroupSection(group: .discretionary, subtotalCents: 100_00, lines: [])))
        #expect(discretionary.spent == "$50.00 spent")
    }

    @Test func aCalendarMonthComparesEveryShorterItemAtItsMonthlyPlan() throws {
        let month = SpendPeriod(periodStart: "2026-11-01", periodEnd: "2026-11-30")
        var spend = BudgetSpend(
            periods: BudgetSpendPeriods(.calendarMonth, shown: month, today: "2026-11-23"))
        spend.byPeriod[month] = TargetSpend(rows: [
            TargetSpendRow(
                targetKind: SpendTarget.budgetLine("g").kind, budgetLineId: "g",
                allowanceMemberId: nil, status: "settled", spentCents: 500_00, transactionCount: 1)
        ])
        let monthly = BudgetSpendPresentation(
            presentation: Self.presentation, spend: spend, isCurrent: true)
        #expect(try #require(monthly.line(id: "g")).period == "Nov 2026 · $500.00 of $650.00")
        #expect(monthly.notBudgeted == "$0.00 not budgeted")
        let needs = try #require(
            monthly.group(
                BudgetGroupSection(group: .needs, subtotalCents: 850_00, period: .monthly, lines: [])))
        #expect(needs.remaining == "$350.00 left")
    }

    @Test func headingsNameTheSpanShown() {
        #expect(ActualSpendPresentation.heading(SpendingRange.payCycle.noun(payCycle: .fortnightly), isCurrent: true) == "Spent this fortnight")
        #expect(ActualSpendPresentation.heading(SpendingRange.payCycle.noun(payCycle: .fortnightly), isCurrent: false) == "Spent that fortnight")
        #expect(
            ActualSpendPresentation.heading(
                SpendingRange.calendarMonth.noun(payCycle: .monthly), isCurrent: true)
                == "Spent this calendar month")
        #expect(SpendingRange.allCases.map(\.label) == ["Pay cycle", "Calendar month"])
    }

    @Test func totalsNotBudgeted() {
        #expect(presentation.notBudgeted == "$45.10 not budgeted")
    }
}
