import Foundation
import Testing

@testable import Nest

/// Runs the fixtures `packages/js-core`'s vitest suite generates through the
/// Swift `Engine`, asserting the output equals what the TypeScript engines
/// produce.
@Suite struct EngineParityTests {
    struct Fixture: Decodable, Sendable, CustomTestStringConvertible {
        var name: String
        var entry: String
        var input: JSONValue
        var expected: JSONValue

        var testDescription: String { name }
    }

    /// A JSON document, compared structurally.
    enum JSONValue: Codable, Equatable, Sendable {
        case null
        case bool(Bool)
        case integer(Int64)
        case number(Double)
        case string(String)
        case array([JSONValue])
        case object([String: JSONValue])

        init(from decoder: Decoder) throws {
            let single = try decoder.singleValueContainer()
            if single.decodeNil() {
                self = .null
            } else if let value = try? single.decode(Bool.self) {
                self = .bool(value)
            } else if let value = try? single.decode(Int64.self) {
                self = .integer(value)
            } else if let value = try? single.decode(Double.self) {
                self = .number(value)
            } else if let value = try? single.decode(String.self) {
                self = .string(value)
            } else if let value = try? single.decode([JSONValue].self) {
                self = .array(value)
            } else {
                self = .object(try single.decode([String: JSONValue].self))
            }
        }

        func encode(to encoder: Encoder) throws {
            var single = encoder.singleValueContainer()
            switch self {
            case .null: try single.encodeNil()
            case .bool(let value): try single.encode(value)
            case .integer(let value): try single.encode(value)
            case .number(let value): try single.encode(value)
            case .string(let value): try single.encode(value)
            case .array(let value): try single.encode(value)
            case .object(let value): try single.encode(value)
            }
        }
    }

    private static let fixtures: [Fixture] = {
        let url = Bundle(for: BundleLocator.self).url(
            forResource: "engine-parity", withExtension: "json")!
        return try! JSONDecoder().decode([Fixture].self, from: Data(contentsOf: url))
    }()

    private final class BundleLocator {}

    /// One engine over the host app's bundled `nest-engines.js`.
    private static let engine = Task { try Engine(bundle: Bundle(for: Engine.self)) }

    @Test(arguments: fixtures)
    func matchesTheTypeScriptEngines(_ fixture: Fixture) async throws {
        let engine = try await Self.engine.value
        let entry = try #require(Engine.Entry(rawValue: fixture.entry))
        let output = try await engine.call(entry, json: JSONEncoder().encode(fixture.input))
        #expect(try JSONDecoder().decode(JSONValue.self, from: output) == fixture.expected)
    }

    @Test func coversEveryEngineEntry() {
        let entries = Set(Self.fixtures.map(\.entry))
        #expect(
            entries == [
                "estimateTax", "summariseHousehold", "projectGoalQueue", "summariseBreakdowns",
                "budgetOverview", "summariseEquity", "cashFlow",
                "payCyclePeriod", "payCycleOffer", "nextPay",
            ])
    }

    @Test func aHouseholdOnItsFirstFortnightlyCycleKeepsThePaydayGrid() async throws {
        let engine = try await Self.engine.value
        let current = try #require(
            Self.fixtures.first { $0.name == "pay cycle period: the current fortnight from a payday" })
        let period: PayCyclePeriod = try await engine.call(.payCyclePeriod, current.input)
        let fortnight = SpendPeriod(periodStart: "2026-11-12", periodEnd: "2026-11-25")
        #expect(
            period
                == PayCyclePeriod(
                    periodStart: fortnight.periodStart, periodEnd: fortnight.periodEnd,
                    cadence: .fortnightly, turn: fortnight))
    }

    @Test func readsAPayCyclePeriodFromStoredRows() async throws {
        let engine = try await Self.engine.value
        let cycles = [
            HouseholdPayCycle(
                cadence: .fortnightly, createdAt: "", householdId: "h", paydayAnchor: nil,
                validFrom: "1970-01-01"),
            HouseholdPayCycle(
                cadence: .monthly, createdAt: "", householdId: "h", paydayAnchor: "2027-01-31",
                validFrom: "2027-01-08"),
        ]
        let period = try await engine.payCyclePeriod(
            PayCyclePeriodInput(cycles: cycles, inflows: [], today: "2027-01-08", offset: 0))
        #expect(
            period
                == PayCyclePeriod(
                    periodStart: "2027-01-08", periodEnd: "2027-01-30", cadence: .monthly,
                    turn: SpendPeriod(periodStart: "2026-12-31", periodEnd: "2027-01-30")))
    }

    @Test func decodesTheNextPayAndAnUnknownPayday() async throws {
        let engine = try await Self.engine.value
        let cycle = { (anchor: String?) in
            HouseholdPayCycle(
                cadence: .fortnightly, createdAt: "", householdId: "h", paydayAnchor: anchor,
                validFrom: "1970-01-01")
        }
        let known = try await engine.nextPay(
            NextPayInput(cycles: [cycle("2027-01-01")], inflows: [], today: "2027-01-02"))
        #expect(known == NextPay(day: "2027-01-15", cadence: .fortnightly, payday: "2027-01-15"))
        let unknown = try await engine.nextPay(
            NextPayInput(cycles: [cycle(nil)], inflows: [], today: "2027-01-02"))
        #expect(unknown == NextPay(day: "2027-01-02", cadence: .fortnightly, payday: nil))
    }

    @Test func decodesThePayCycleOfferAndItsAbsence() async throws {
        let engine = try await Self.engine.value
        for (name, cadence) in [("fortnightly", PlanPeriod.monthly), ("monthly", nil)] {
            let fixture = try #require(
                Self.fixtures.first {
                    $0.name == "pay cycle offer: a monthly salary on a \(name) cycle"
                })
            let offer: PayCycleOffer = try await engine.call(.payCycleOffer, fixture.input)
            #expect(offer.cadence == cadence)
        }
    }

    @Test func decodesTheMicrodollarTradeEstimateToExactCents() async throws {
        let fixture = try #require(Self.fixtures.first { $0.name.contains("microdollar") })
        let engine = try await Self.engine.value
        let estimate: TaxEstimate = try await engine.call(.estimateTax, fixture.input)
        #expect(estimate.annualGrossCents == 515_060_734)
        #expect(estimate.members.map(\.memberId) == ["m1"])
    }

    @Test func decodesTheBufferAndGoalQueueIntoTypedResults() async throws {
        let engine = try await Self.engine.value
        let summary = try #require(
            Self.fixtures.first { $0.name == "fortnightly buffer: a salary with needs and savings lines" })
        let buffer: BudgetSummary = try await engine.call(.summariseHousehold, summary.input)
        #expect(buffer.available.fortnightlyCents == 3_456_92)
        #expect(buffer.afterSaving.fortnightlyCents == 3_456_92 - 2_000_00 - 400_00)
        #expect(buffer.available.weeklyCents == 1_728_46)
        #expect(buffer.available.monthlyCents == 7_490_00)
        #expect(buffer.groups.needs.monthlyCents == 4_333_33)

        let queue = try #require(Self.fixtures.first { $0.name == "goal queue: case 1" })
        let projection: GoalQueueProjection = try await engine.call(.projectGoalQueue, queue.input)
        #expect(projection.active.count == 2)
        #expect(projection.queued.count == 3)
        #expect(projection.queued[1].alreadyMet)
        #expect(projection.queued[0].projectedStartDate == "2027-09-07")
        #expect(projection.active[0].requiredFortnightlyContributionCents == nil)
    }

    /// The typed results carry every key the engine returns, so encoding one gives the output back.
    @Test func typedResultsCarryEveryPeriodTheEngineReturns() async throws {
        let engine = try await Self.engine.value
        func check<Output: Codable & Sendable>(_ entry: Engine.Entry, as type: Output.Type) async throws {
            let fixture = try #require(Self.fixtures.first { $0.entry == entry.rawValue })
            let typed: Output = try await engine.call(entry, fixture.input)
            let encoded = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(typed))
            #expect(encoded == fixture.expected, "\(entry.rawValue)")
        }
        try await check(.estimateTax, as: TaxEstimate.self)
        try await check(.summariseHousehold, as: BudgetSummary.self)
        try await check(.budgetOverview, as: BudgetOverview.self)
        try await check(.summariseBreakdowns, as: BreakdownRollups.self)
    }

    @Test func aBundleWithoutTheScriptFails() throws {
        let empty = try #require(Bundle(path: NSTemporaryDirectory()))
        #expect(throws: Engine.Failure.bundleMissing) { _ = try Engine(bundle: empty) }
    }
}
