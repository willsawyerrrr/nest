import Foundation
import Observation

extension [HouseholdPayCycle] {
    /// The cycle in force on local day `day`; the earliest also covers every day before it.
    func inForce(on day: String) -> HouseholdPayCycle? {
        filter { $0.validFrom <= day }.max { $0.validFrom < $1.validFrom }
            ?? self.min { $0.validFrom < $1.validFrom }
    }

    /// The change still to come after local day `day`.
    func pending(after day: String) -> HouseholdPayCycle? {
        filter { $0.validFrom > day }.min { $0.validFrom < $1.validFrom }
    }

    /// The cadence in force on local day `day`; fortnightly until the cycle is known.
    func cadence(on day: String) -> PlanPeriod { inForce(on: day)?.cadence ?? .fortnightly }
}

/// How often an inflow's pay arrives, with every spelling of a cadence made one.
struct PayCadence: Equatable, Sendable {
    let frequency: Frequency
    let interval: Int?

    /// `nil` for a one-off, which has no cadence.
    init?(_ inflow: Inflow) {
        guard inflow.paidOn == nil,
            let frequency = inflow.paySchedule ?? inflow.schedule
        else { return nil }
        let interval =
            inflow.paySchedule == nil ? inflow.intervalCount : inflow.payIntervalCount
        switch (frequency, interval) {
        case (.everyNWeeks, 1): self.init(.weekly)
        case (.everyNWeeks, 2): self.init(.fortnightly)
        case (.everyNMonths, 1): self.init(.monthly)
        case (.everyNWeeks, _), (.everyNMonths, _): self.init(frequency, interval)
        default: self.init(frequency)
        }
    }

    private init(_ frequency: Frequency, _ interval: Int? = nil) {
        self.frequency = frequency
        self.interval = interval
    }
}

/// An offer to move the household to the cadence a salary or wage arrives on.
struct PayCycleSwitchOffer: Equatable, Identifiable, Sendable {
    let inflowID: String
    let inflowName: String
    /// The cadence offered.
    let cadence: PlanPeriod
    /// The cadence the household is on, or is due to change to.
    let current: PlanPeriod
    /// The inflow's first payday, when it is known.
    let firstPayday: String?

    var id: String { inflowID }
}

/// Every row the household's pay cycle is read from.
struct PayCycleRows: Sendable {
    var cycles: [HouseholdPayCycle] = []
    var inflows: [Inflow] = []
    var households: [Household] = []

    static var sources: [TableSource<PayCycleRows>] {
        [
            .table(HouseholdPayCycle.self) { $0.cycles = $1 },
            .table(Inflow.self) { $0.inflows = $1 },
            .table(Household.self) { $0.households = $1 },
        ]
    }

    /// Whether the household has said when it is paid, on the cycle or on an inflow.
    func knowsPayday(on day: String) -> Bool {
        cycles.inForce(on: day)?.paydayAnchor != nil
            || inflows.contains {
                ($0.type == .salary || $0.type == .wage) && $0.paidOn == nil && $0.payAnchorDate != nil
            }
    }
}

/// The signed-in household's pay cycle, shared by every screen: what is in force,
/// any change still to come, changing it, and whether a salary or wage calls for that.
@MainActor @Observable
final class PayCycleStore {
    static let shared = PayCycleStore()

    /// The stored history; empty until it loads.
    private(set) var cycles: [HouseholdPayCycle] = []
    /// The first payday after today; `nil` while the household has confirmed none.
    private(set) var nextPayday: String?

    private var timeZone = TimeZone.current
    /// Bumped on sign-out, so a load under way for the last household is dropped.
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private let data: NestData
    @ObservationIgnored private let place:
        @Sendable (PayCyclePeriodInput) async throws -> PayCyclePeriod
    @ObservationIgnored private let match:
        @Sendable (PayCycleOfferInput) async throws -> PayCycleOffer
    @ObservationIgnored private let now: @Sendable () -> Date

    init(
        data: NestData = .live,
        place: @escaping @Sendable (PayCyclePeriodInput) async throws -> PayCyclePeriod =
            ScreenEngine.payCyclePeriod,
        match: @escaping @Sendable (PayCycleOfferInput) async throws -> PayCycleOffer =
            ScreenEngine.payCycleOffer,
        now: @escaping @Sendable () -> Date = Date.init
    ) {
        self.data = data
        self.place = place
        self.match = match
        self.now = now
    }

    /// The household's local day.
    var today: String { InflowsPresentation.isoDate(now(), in: timeZone) }

    var inForce: HouseholdPayCycle? { cycles.inForce(on: today) }
    var pending: HouseholdPayCycle? { cycles.pending(after: today) }
    var cadence: PlanPeriod { cycles.cadence(on: today) }
    /// The cadence the household is on, or is due to change to.
    var latestCadence: PlanPeriod { pending?.cadence ?? cadence }

    /// Reads the cycle, cached first. A failed read keeps what is already held.
    func load() async {
        let generation = generation
        let stream = RowsCombiner.stream(
            initial: PayCycleRows(), sources: PayCycleRows.sources, data: data)
        do {
            for try await snapshot in stream {
                let rows = snapshot.rows
                let zone = Household.timeZone(of: rows.households)
                let day = InflowsPresentation.isoDate(now(), in: zone)
                let next = rows.knowsPayday(on: day)
                    ? try await place(
                        PayCyclePeriodInput(
                            cycles: rows.cycles, inflows: rows.inflows, today: day, offset: 1)
                    ).periodStart : nil
                guard generation == self.generation else { return }
                timeZone = zone
                cycles = rows.cycles
                nextPayday = next
            }
        } catch {
            Log.info("Pay cycle not refreshed")
        }
    }

    /// Forgets the household's cycle, as on sign-out or moving household.
    func clear() {
        generation += 1
        cycles = []
        nextPayday = nil
    }

    /// Moves the household to `cadence`, stepping from `payday`: from that day when
    /// it is still to come, else from today.
    func change(to cadence: PlanPeriod, payday: String?) async throws {
        try await data.call(
            "set_household_pay_cycle",
            params: PayCycleParams(
                cadence: cadence, paydayAnchor: payday, from: payday.flatMap { $0 > today ? $0 : nil }),
            invalidating: [HouseholdPayCycle.table])
        await load()
    }

    /// Cancels the change still to come, keeping the cycle in force.
    func cancelPending() async throws {
        guard let inForce else { return }
        try await data.call(
            "set_household_pay_cycle",
            params: PayCycleParams(cadence: inForce.cadence, paydayAnchor: inForce.paydayAnchor, from: nil),
            invalidating: [HouseholdPayCycle.table])
        await load()
    }

    /// The switch to offer once `inflow` is saved over `previous` (`nil` for a new
    /// one). `nil` where its cadence is unchanged or matches the household's, for
    /// anything but a recurring salary or wage, and for one that has already ended.
    func offer(for inflow: Inflow, replacing previous: Inflow?) async -> PayCycleSwitchOffer? {
        if let previous, PayCadence(previous) == PayCadence(inflow) { return nil }
        if cycles.isEmpty { await load() }
        if let endsOn = inflow.endsOn, endsOn < today { return nil }
        let current = latestCadence
        guard !cycles.isEmpty,
            let cadence = try? await match(PayCycleOfferInput(inflow: inflow, cadence: current)).cadence
        else { return nil }
        return PayCycleSwitchOffer(
            inflowID: inflow.id, inflowName: inflow.name, cadence: cadence, current: current,
            firstPayday: await firstPayday(of: inflow, on: cadence))
    }

    /// The first payday from `inflow`'s start: its confirmed payday, stepped on to
    /// the start when that is later. With none confirmed, a start day from today on.
    private func firstPayday(of inflow: Inflow, on cadence: PlanPeriod) async -> String? {
        guard let anchor = inflow.payAnchorDate else {
            return inflow.startsOn.flatMap { $0 >= today ? $0 : nil }
        }
        guard let startsOn = inflow.startsOn, startsOn > anchor else { return anchor }
        let cycle = HouseholdPayCycle(
            cadence: cadence, createdAt: "", householdId: inflow.householdId, paydayAnchor: anchor,
            validFrom: anchor)
        // The turn holding the day before the start ends the day before the first payday.
        let before = try? await place(
            PayCyclePeriodInput(
                cycles: [cycle], inflows: [], today: SpendDates.adding(-1, to: startsOn), offset: 1))
        return before?.periodStart ?? anchor
    }
}

/// `set_household_pay_cycle`'s arguments; a null `from` is today.
struct PayCycleParams: Encodable, Equatable, Sendable {
    let cadence: PlanPeriod
    let paydayAnchor: String?
    let from: String?

    enum CodingKeys: String, CodingKey {
        case cadence = "p_cadence"
        case paydayAnchor = "p_payday_anchor"
        case from = "p_from"
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(cadence, forKey: .cadence)
        try container.encode(paydayAnchor, forKey: .paydayAnchor)
        try container.encode(from, forKey: .from)
    }
}
