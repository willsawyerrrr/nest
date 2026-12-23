import Foundation
import Testing

@testable import Nest

/// A stubbed Supabase whose tables answer by name; writes to a failing name get a 500.
private final class Server: @unchecked Sendable {
    private let lock = NSLock()
    var bodies: [String: String] = [
        "households": """
            [{"id":"h","name":"Home","created_at":"","updated_at":"","invite_code":null,\
            "invite_code_expires_at":null,"pay_account_id":null,"timezone":"UTC"}]
            """,
        "members": """
            [{"id":"m1","household_id":"h","name":"Ada","email":null,"user_id":"u","date_of_birth":null,\
            "up_connected_at":null,"up_sync_failed_at":null,"created_at":"","updated_at":""}]
            """,
        "household_pay_cycle": cycles([("1970-01-01", "fortnightly", nil)]),
    ]
    var failing: Set<String> = []
    private var recorded: [(name: String, method: String, body: [String: Any])] = []
    var writes: [(name: String, method: String, body: [String: Any])] {
        lock.withLock { recorded }.filter { $0.method != "GET" }
    }

    static func cycles(_ rows: [(from: String, cadence: String, anchor: String?)]) -> String {
        "["
            + rows.map {
                """
                {"household_id":"h","valid_from":"\($0.from)","cadence":"\($0.cadence)",\
                "payday_anchor":\($0.anchor.map { "\"\($0)\"" } ?? "null"),"created_at":""}
                """
            }.joined(separator: ",") + "]"
    }

    func data() -> NestData {
        NestData(
            api: SupabaseAPI(
                baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a",
                accessToken: { "t" },
                send: { request in
                    let name = request.url!.lastPathComponent
                    let body = request.httpBody.flatMap {
                        try? JSONSerialization.jsonObject(with: $0) as? [String: Any]
                    }
                    self.lock.withLock {
                        self.recorded.append((name, request.httpMethod ?? "", body ?? [:]))
                    }
                    let failed = self.failing.contains(name)
                    return (
                        Data((failed ? "{}" : self.bodies[name] ?? "[]").utf8),
                        HTTPURLResponse(
                            url: request.url!, statusCode: failed ? 500 : 200, httpVersion: nil,
                            headerFields: nil)!)
                }),
            cache: RowCache(
                directory: FileManager.default.temporaryDirectory
                    .appendingPathComponent("PayCycleTests-\(UUID().uuidString)", isDirectory: true)),
            userID: { "u" })
    }
}

private func inflow(
    _ type: InflowType = .salary, id: String = "i1", pay: Frequency? = .monthly, interval: Int? = nil,
    schedule: Frequency? = .annual, anchor: String? = nil, startsOn: String? = nil,
    endsOn: String? = nil, paidOn: String? = nil
) -> Inflow {
    Inflow(
        amountCents: 120_000_00, arrivesEveryPayPeriod: true, attractsSuper: true, createdAt: "",
        endsOn: endsOn, hourlyRateCents: nil, hoursPerPeriod: nil, householdId: "h", id: id,
        intervalCount: nil, isJoint: false, memberId: "m1", memberSplitPercent: nil, name: "Acme",
        oneOffTaxTreatment: nil, paidOn: paidOn, payAnchorDate: anchor, payIntervalCount: interval,
        paySchedule: pay, schedule: schedule, startsOn: startsOn, taxable: true, type: type,
        updatedAt: "", yearsOfService: nil)
}

private func json(_ inflows: [Inflow]) -> String {
    String(decoding: try! JSONEncoder().encode(inflows), as: UTF8.self)
}

/// 2026-12-23T00:00:00Z.
private let now = Date(timeIntervalSince1970: 1_797_984_000)

@MainActor
@Suite struct PayCycleStoreTests {
    private func store(_ server: Server) -> PayCycleStore {
        PayCycleStore(data: server.data(), now: { now })
    }

    @Test func readsTheCycleInForceAndTheOneToCome() async {
        let server = Server()
        server.bodies["household_pay_cycle"] = Server.cycles([
            ("1970-01-01", "fortnightly", nil), ("2027-01-15", "monthly", "2027-01-15"),
        ])
        let store = store(server)
        #expect(store.cadence == .fortnightly && store.pending == nil)
        await store.load()
        #expect(store.today == "2026-12-23")
        #expect(store.cadence == .fortnightly)
        #expect(store.pending?.cadence == .monthly)
        #expect(store.latestCadence == .monthly)
        #expect(store.nextPayday == nil)
        store.clear()
        #expect(store.cycles.isEmpty)
    }

    @Test func theNextPaydayComesFromTheCycleOrAConfirmedInflow() async {
        let server = Server()
        server.bodies["inflows"] = json([inflow(pay: .fortnightly, anchor: "2026-12-10")])
        let fromInflow = store(server)
        await fromInflow.load()
        #expect(fromInflow.nextPayday == "2026-12-24")

        server.bodies["household_pay_cycle"] = Server.cycles([("2026-12-01", "monthly", "2026-10-31")])
        let fromCycle = store(server)
        await fromCycle.load()
        #expect(fromCycle.nextPayday == "2026-12-31")
    }

    @Test func thePlanOpensOnTheCycleAndFollowsIt() async {
        let server = Server()
        let store = store(server)
        let periods = ViewPeriodStore(payCycle: { store.cadence })
        #expect(periods.period == .fortnightly)
        server.bodies["household_pay_cycle"] = Server.cycles([("2026-12-01", "monthly", nil)])
        await store.load()
        #expect(periods.period == .monthly)
        periods.period = .weekly
        server.bodies["household_pay_cycle"] = Server.cycles([("2026-12-01", "fortnightly", nil)])
        await store.load()
        #expect(periods.period == .weekly)
        periods.reset()
        #expect(periods.period == .fortnightly)
    }

    @Test func aPaydayToComeSchedulesTheChangeAndAPastOneAppliesToday() async throws {
        let server = Server()
        let store = store(server)
        await store.load()
        try await store.change(to: .monthly, payday: "2027-01-15")
        try await store.change(to: .monthly, payday: "2026-12-15")
        try await store.change(to: .monthly, payday: "2026-12-23")
        let bodies = server.writes.map(\.body)
        #expect(server.writes.allSatisfy { $0.name == "set_household_pay_cycle" })
        #expect(bodies.map { $0["p_from"] as? String } == ["2027-01-15", nil, nil])
        #expect(
            bodies.map { $0["p_payday_anchor"] as? String } == ["2027-01-15", "2026-12-15", "2026-12-23"])
    }

    @Test func cancellingAPendingChangeSetsTheCycleInForce() async throws {
        let server = Server()
        server.bodies["household_pay_cycle"] = Server.cycles([
            ("2026-12-01", "weekly", "2026-12-03"), ("2027-01-15", "monthly", "2027-01-15"),
        ])
        let store = store(server)
        await store.load()
        try await store.cancelPending()
        let body = try #require(server.writes.first?.body)
        #expect(body["p_cadence"] as? String == "weekly")
        #expect(body["p_payday_anchor"] as? String == "2026-12-03")
        #expect(body["p_from"] is NSNull)
    }

    // MARK: Offers

    @Test func offersAnySalaryOrWageOnAnotherCadence() async {
        let store = store(Server())
        #expect(await store.offer(for: inflow(), replacing: nil)?.cadence == .monthly)
        #expect(await store.offer(for: inflow(.wage, pay: .weekly), replacing: nil)?.cadence == .weekly)
        #expect(await store.offer(for: inflow(pay: .fortnightly), replacing: nil) == nil)
        #expect(await store.offer(for: inflow(pay: .everyNWeeks, interval: 2), replacing: nil) == nil)
    }

    @Test func neverOffersForOtherTypesOneOffsUnmatchedCadencesOrEndedPay() async {
        let store = store(Server())
        for type in [InflowType.reimbursement, .other, .gift, .hobby] {
            #expect(await store.offer(for: inflow(type), replacing: nil) == nil)
        }
        #expect(
            await store.offer(
                for: inflow(pay: nil, schedule: nil, paidOn: "2026-12-30"), replacing: nil) == nil)
        #expect(await store.offer(for: inflow(pay: nil), replacing: nil) == nil)
        #expect(await store.offer(for: inflow(endsOn: "2026-12-01"), replacing: nil) == nil)
    }

    @Test func anEditOffersOnlyWhenItChangesTheCadence() async {
        let store = store(Server())
        #expect(await store.offer(for: inflow(), replacing: inflow(pay: .fortnightly))?.cadence == .monthly)
        #expect(await store.offer(for: inflow(anchor: "2026-12-15"), replacing: inflow()) == nil)
        #expect(await store.offer(for: inflow(endsOn: "2027-02-01"), replacing: inflow()) == nil)
        // The same cadence spelt another way.
        #expect(
            await store.offer(for: inflow(pay: .everyNMonths, interval: 1), replacing: inflow()) == nil)
    }

    @Test func comparesWithAChangeAlreadyComing() async {
        let server = Server()
        server.bodies["household_pay_cycle"] = Server.cycles([
            ("1970-01-01", "fortnightly", nil), ("2027-01-15", "monthly", "2027-01-15"),
        ])
        let store = store(server)
        #expect(await store.offer(for: inflow(), replacing: nil) == nil)
        let back = await store.offer(for: inflow(pay: .fortnightly), replacing: nil)
        #expect(back?.cadence == .fortnightly && back?.current == .monthly)
    }

    @Test func startsFromTheFirstPaydayWhereItIsKnown() async {
        let store = store(Server())
        func payday(_ inflow: Inflow) async -> String? {
            await store.offer(for: inflow, replacing: nil)?.firstPayday
        }
        #expect(await payday(inflow(anchor: "2026-12-15")) == "2026-12-15")
        // Paid on the 15th from a start on 4 January.
        #expect(await payday(inflow(anchor: "2026-11-15", startsOn: "2027-01-04")) == "2027-01-15")
        #expect(await payday(inflow(anchor: "2026-11-15", startsOn: "2027-01-15")) == "2027-01-15")
        #expect(await payday(inflow(startsOn: "2027-01-04")) == "2027-01-04")
        // A start long past is no payday, so the offer asks.
        #expect(await payday(inflow(startsOn: "2024-02-01")) == nil)
        #expect(await payday(inflow()) == nil)
    }

    @Test func offersNothingWhileTheCycleCannotBeRead() async {
        let server = Server()
        server.failing = ["household_pay_cycle"]
        #expect(await store(server).offer(for: inflow(), replacing: nil) == nil)
    }

    @Test func namesTheCadencesAndWhenTheChangeStarts() {
        let offer = PayCycleSwitchOffer(
            inflowID: "i1", inflowName: "Acme", cadence: .monthly, current: .fortnightly, firstPayday: nil)
        #expect(PayCyclePresentation.offerTitle(offer) == "Switch to a monthly pay cycle?")
        #expect(PayCyclePresentation.offerMessage(offer).hasPrefix("Acme is saved. It is paid monthly"))
        #expect(PayCyclePresentation.declineLabel(offer) == "Stay fortnightly")
        #expect(PayCyclePresentation.starts("2027-01-15", today: "2026-12-23") == "Starts on 15 Jan 2027")
        #expect(PayCyclePresentation.starts("2026-12-15", today: "2026-12-23") == "Starts today")
    }
}

@MainActor
@Suite struct PayCycleOfferScreensTests {
    private func planning() -> PlanningStore {
        PlanningStore(defaults: UserDefaults(suiteName: "PayCycleTests-\(UUID().uuidString)")!)
    }

    private func inflows(_ server: Server, planning: PlanningStore) -> InflowsViewModel {
        let data = server.data()
        return InflowsViewModel(
            data: data, summarise: { _ in InflowFortnightlies(items: []) },
            previewDraft: { _ in InflowDraftPreview() }, now: { now }, planning: planning,
            payCycles: PayCycleStore(data: data, now: { now }))
    }

    private func input(_ inflow: Inflow) throws -> InflowInput {
        let members = try JSONDecoder().decode(
            [Member].self, from: Data(Server().bodies["members"]!.utf8))
        return try #require(InflowFormState(initial: inflow, members: members).input)
    }

    @Test func aNewSalarySavesThenOffersAndAFailedSwitchKeepsIt() async throws {
        let server = Server()
        let model = inflows(server, planning: planning())
        await model.load()
        server.bodies["inflows"] = json([inflow(anchor: "2027-01-15")])
        try await model.create(input(inflow(anchor: "2027-01-15")))
        #expect(server.writes.map(\.name) == ["inflows"])
        #expect(model.payCycleOffer?.firstPayday == "2027-01-15")

        server.failing = ["set_household_pay_cycle"]
        await #expect(throws: NestError.self) {
            try await model.payCycles.change(to: .monthly, payday: "2027-01-15")
        }
        #expect(model.state.value?.rows.inflows.map(\.id) == ["i1"])
        #expect(model.payCycles.cadence == .fortnightly)
    }

    @Test func anEditKeepingTheCadenceOffersNothing() async throws {
        let server = Server()
        server.bodies["inflows"] = json([inflow()])
        let model = inflows(server, planning: planning())
        await model.load()
        try await model.update(id: "i1", input(inflow()))
        #expect(model.payCycleOffer == nil)
    }

    @Test func planningDraftsNeverOfferAndSavingThemOffersOnce() async throws {
        let server = Server()
        server.bodies["inflows"] = json([inflow(id: "old", pay: .fortnightly)])
        let planning = planning()
        let drafts = inflows(server, planning: planning)
        await drafts.load()
        planning.enter()
        try await drafts.create(input(inflow(anchor: "2027-01-15")))
        try await drafts.create(input(inflow(pay: .weekly)))
        #expect(drafts.payCycleOffer == nil)
        #expect(server.writes.isEmpty)

        let data = server.data()
        let model = PlanningViewModel(
            data: data, planning: planning, now: { now },
            payCycles: PayCycleStore(data: data, now: { now }))
        await model.load()
        await model.save()
        #expect(model.saveError == nil)
        #expect(server.writes.map(\.name) == ["commit_planning_changes"])
        #expect(model.payCycleOffer?.cadence == .monthly)
        #expect(planning.pendingCount == 0)
    }

    @Test func aFailedPlanningSaveOffersNothing() async throws {
        let server = Server()
        server.failing = ["commit_planning_changes"]
        let planning = planning()
        let drafts = inflows(server, planning: planning)
        await drafts.load()
        planning.enter()
        try await drafts.create(input(inflow()))
        let data = server.data()
        let model = PlanningViewModel(
            data: data, planning: planning, now: { now },
            payCycles: PayCycleStore(data: data, now: { now }))
        await model.load()
        await model.save()
        #expect(model.saveError != nil && model.payCycleOffer == nil)
        #expect(planning.pendingCount == 1)
    }
}

@MainActor
@Suite struct PayCycleSpendingTests {
    private func spending(_ server: Server) -> ActualSpendViewModel {
        ActualSpendViewModel(data: server.data(), now: { now }, periods: ViewPeriodStore())
    }

    @Test func aChangeCutsThePeriodsEitherSideOfIt() async throws {
        let server = Server()
        server.bodies["household_pay_cycle"] = Server.cycles([
            ("1970-01-01", "fortnightly", "2026-12-03"), ("2026-12-20", "monthly", "2026-12-15"),
        ])
        let model = spending(server)
        await model.load()
        let current = try #require(model.spend?.periods)
        #expect(current.shown == SpendPeriod(periodStart: "2026-12-20", periodEnd: "2027-01-14"))
        #expect(current.turn == SpendPeriod(periodStart: "2026-12-15", periodEnd: "2027-01-14"))
        #expect(current.isCut)
        #expect(model.planPeriod == .monthly && model.noun == "pay month")
        // 26 of 31 days.
        #expect(current.ofTurn(3_100_00) == 2_600_00)

        model.previous()
        await model.load()
        let before = try #require(model.spend?.periods)
        #expect(before.shown == SpendPeriod(periodStart: "2026-12-17", periodEnd: "2026-12-19"))
        #expect(before.cadence == .fortnightly && model.noun == "fortnight")
        #expect(before.ofTurn(1_400_00) == 300_00)

        model.previous()
        await model.load()
        let whole = try #require(model.spend?.periods)
        #expect(whole.shown == SpendPeriod(periodStart: "2026-12-03", periodEnd: "2026-12-16"))
        #expect(!whole.isCut && whole.ofTurn(1_400_00) == 1_400_00)
    }

    @Test func aCalendarMonthIgnoresThePayCycle() async throws {
        let server = Server()
        server.bodies["household_pay_cycle"] = Server.cycles([("2026-12-20", "weekly", "2026-12-17")])
        let model = spending(server)
        model.range = .calendarMonth
        await model.load()
        #expect(model.period == SpendPeriod(periodStart: "2026-12-01", periodEnd: "2026-12-31"))
        #expect(model.planPeriod == .monthly && model.noun == "calendar month")
        #expect(model.spend?.periods.isCut == false)
    }

    @Test func itemsAreComparedOverTheShortestPeriodHoldingAWholeTurn() {
        func window(_ frequency: Frequency, _ interval: Int? = nil, on cycle: PlanPeriod) -> SpendWindow {
            SpendWindow(frequency, interval: interval, payCycle: cycle)
        }
        #expect(window(.weekly, on: .weekly) == .payCycle)
        #expect(window(.fortnightly, on: .weekly) == .month)
        #expect(window(.monthly, on: .weekly) == .month)
        for frequency in [Frequency.weekly, .fortnightly, .monthly] {
            #expect(window(frequency, on: .monthly) == .payCycle)
        }
        #expect(window(.everyNWeeks, 4, on: .monthly) == .payCycle)
        #expect(window(.quarterly, on: .monthly) == .quarter)
    }

    @Test func aCutPeriodComparesWithItsPartOfThePlan() {
        let spend = ActualSpendPresentation.groupSpend(
            plannedCents: 300_00, spent: SpendTotals(settledCents: 120_00), partOfPlan: true)
        #expect(spend.spent == "$120.00 of $300.00 spent")
        #expect(spend.remaining == "$180.00 left")
    }
}
