import Foundation
import Testing

@testable import Nest

/// Holds the native Pay splits screen to the PWA's figures: `splits-parity.json`
/// carries a household's rows and the routing, rounding, drift and grouping the
/// PWA's Splits code produces from them. The screen's own assembly
/// (`SplitsRows.input`) feeds the bundled engine and `SplitsPresentation`, and
/// the result must equal them.
@Suite struct SplitsParityTests {
    struct ExpectedRow: Decodable, Equatable {
        var accountId: String
        var label: String
        var exactCents: Int
        var roundedCents: Int
        var configuredCents: Int?
        var needsUpdate: Bool
        var lines: [PaySplitRoutes.Line]
    }

    struct Expected: Decodable {
        var payAccountId: String?
        var routes: PaySplitRoutes
        var recommended: [ExpectedRow]
        var stays: [ExpectedRow]
    }

    struct Fixture: Decodable, Sendable {
        var name: String
        var rows: SplitsRows
        var expected: Expected
    }

    private final class BundleLocator {}

    private static let fixtures: [Fixture] = {
        let url = Bundle(for: BundleLocator.self).url(
            forResource: "splits-parity", withExtension: "json")!
        return try! JSONDecoder().decode([Fixture].self, from: Data(contentsOf: url))
    }()

    private static func expectedRows(_ rows: [SplitRow]) -> [ExpectedRow] {
        rows.map {
            ExpectedRow(
                accountId: $0.id, label: $0.label, exactCents: $0.exactCents,
                roundedCents: $0.roundedCents, configuredCents: $0.configured?.cents,
                needsUpdate: $0.needsUpdate, lines: $0.lines)
        }
    }

    @Test func screenAssemblyMatchesThePWAFigures() async throws {
        let engine = try Engine(bundle: Bundle(for: Engine.self))
        for fixture in Self.fixtures {
            let routes = try await engine.paySplitRoutes(fixture.rows.input(on: "2026-12-01"))
            #expect(routes == fixture.expected.routes, "\(fixture.name)")

            let presentation = SplitsPresentation(
                content: SplitsContent(rows: fixture.rows, routes: routes))
            #expect(presentation.payAccountId == fixture.expected.payAccountId)
            #expect(
                Self.expectedRows(presentation.recommended) == fixture.expected.recommended,
                "\(fixture.name)")
            #expect(
                Self.expectedRows(presentation.stays) == fixture.expected.stays, "\(fixture.name)")
        }
    }

    @Test func aMonthlyHouseholdSplitsPerMonthAndSetsEveryFortnightlySplitAgain() async throws {
        let engine = try Engine(bundle: Bundle(for: Engine.self))
        let rows = Self.fixtures[0].rows
        let routes = try await engine.paySplitRoutes(rows.input(on: "2026-12-01"))
        let presentation = SplitsPresentation(
            content: SplitsContent(rows: rows, routes: routes, cadence: .monthly))
        // Rent $2,400.00 and an allowance of $600.00, both monthly.
        let bills = try #require(presentation.recommended.first { $0.label == "Bills" })
        #expect(bills.exactCents == 3_000_00 && bills.roundedCents == 3_000_00)
        #expect(bills.driftNote == "was $1,385.00 / fn → $3,000.00 / mo")
        #expect(bills.lines.map { $0.cents(in: .monthly) }.reduce(0, +) == bills.exactCents)
        #expect(presentation.rowsToUpdate == presentation.recommended.count)
        #expect(presentation.intro.contains("Amounts are the monthly total"))
        #expect(presentation.unassignedMessage.hasPrefix("$130.00 / mo"))
    }

    @Test func theFirstHouseholdFlagsDriftAndOffersTheChooser() async throws {
        let engine = try Engine(bundle: Bundle(for: Engine.self))
        let rows = Self.fixtures[0].rows
        let presentation = SplitsPresentation(
            content: SplitsContent(rows: rows, routes: try await engine.paySplitRoutes(rows.input(on: "2026-12-01"))))
        #expect(presentation.rowsToUpdate == 2)
        #expect(presentation.stays.map(\.id) == [rows.payAccountId])
        #expect(presentation.canChoosePayAccount)
        #expect(presentation.spendingAccounts.map(\.label) == ["Bills", "Spending"])
        #expect(presentation.unassignedCents == 6_000)
        #expect(presentation.intro.contains("Amounts are the fortnightly total"))
        // The super-linked account never appears as a split target.
        #expect(!presentation.recommended.contains { $0.label == "Super" })
    }

    @Test func withNoPayAccountEveryRoutedAccountIsASplit() async throws {
        let engine = try Engine(bundle: Bundle(for: Engine.self))
        let rows = Self.fixtures[1].rows
        let routes = try await engine.paySplitRoutes(rows.input(on: "2026-12-01"))
        let presentation = SplitsPresentation(content: SplitsContent(rows: rows, routes: routes))
        #expect(!presentation.hasPayAccount && presentation.stays.isEmpty)
        #expect(presentation.recommended.contains { $0.label == "Spending" })
    }

    @Test func saysThereIsNothingToChooseWithoutASpendingAccount() {
        let routes = PaySplitRoutes(
            accounts: [],
            unassigned: .init(weeklyCents: 0, fortnightlyCents: 0, monthlyCents: 0))
        let presentation = SplitsPresentation(
            content: SplitsContent(rows: SplitsRows(), routes: routes))
        #expect(!presentation.canChoosePayAccount)
        #expect(presentation.paidIntoPlaceholder == "No spending accounts yet")
    }

    @Test func anAccountWhoseLastLineStopsAsksForItsSplitToBeRemoved() async throws {
        let engine = try Engine(bundle: Bundle(for: Engine.self))
        let rows = Self.fixtures[0].rows
        var routes = try await engine.paySplitRoutes(rows.input(on: "2026-12-01"))
        let confirmed = try #require(
            SplitsPresentation(content: SplitsContent(rows: rows, routes: routes))
                .recommended.first { $0.configured != nil })
        routes.accounts.removeAll { $0.accountId == confirmed.id }

        let presentation = SplitsPresentation(content: SplitsContent(rows: rows, routes: routes))
        let stopped = try #require(presentation.recommended.first { $0.id == confirmed.id })
        #expect(stopped.isStopped && stopped.needsUpdate && stopped.roundedCents == 0)
        #expect(stopped.driftNote.hasSuffix("→ $0.00 / fn"))
        #expect(!presentation.stays.contains { $0.id == confirmed.id })
    }
}
