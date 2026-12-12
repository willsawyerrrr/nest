import Foundation
import Testing

@testable import Nest

struct RouteTests {
    @Test func pathsAreUniqueAndAbsolute() {
        let paths = Route.allCases.map(\.path)
        #expect(Set(paths).count == paths.count)
        #expect(paths.allSatisfy { $0.hasPrefix("/") })
    }

    @Test func navMirrorsThePWAGroups() {
        #expect(NavSection.summary.routes.map(\.path) == ["/summary"])
        #expect(
            NavSection.plan.routes.map(\.path)
                == ["/inflows", "/budget", "/breakdowns", "/gifts", "/splits"])
        #expect(
            NavSection.grow.routes.map(\.path)
                == [
                    "/net-worth", "/accounts", "/goals", "/wishlist", "/super", "/equity",
                    "/investments",
                ])
        #expect(
            NavSection.tax.routes.map(\.path)
                == ["/tax", "/payslips", "/deductions", "/help-debt", "/eofy"])
        #expect(
            NavSection.settings.routes.map(\.path)
                == [
                    "/settings/account", "/settings/members", "/settings/connections",
                    "/settings/notifications", "/settings/planning-mode", "/settings/documents",
                ])
    }

    @Test func routesOutsideTheNavHaveNoSection() {
        #expect(
            Route.allCases.filter { $0.section == nil }
                == [.planning, .allowance, .whatsNew])
    }

    @MainActor @Test func everyRouteIsNative() {
        for route in Route.allCases {
            guard case .native = route.content() else {
                Issue.record("\(route) is not native")
                continue
            }
        }
    }

    @MainActor @Test func spendingTransactionsTheirReviewAndPayeesSitUnderReview() {
        #expect(Route.spending.path == "/spending")
        #expect(Route.spending.title == "Spending")
        #expect(Route.transactions.path == "/transactions")
        #expect(Route.transactions.title == "Transactions")
        #expect(Route.transactionReview.path == "/transactions/review")
        #expect(Route.transactionReview.title == "To review")
        #expect(Route.payees.path == "/transactions/payees")
        #expect(Route.payees.title == "Payees")
        #expect(NavSection.review.routes == [.spending, .transactions, .transactionReview, .payees])
        guard case .native = Route.transactionReview.content(id: "t1"), case .native = Route.payees.content()
        else {
            Issue.record("transaction review or payees is not native")
            return
        }
    }

    @Test func mapsRoutesToWebURLs() {
        let base = URL(string: "https://example.com")!
        #expect(
            Route.url(forPath: "/summary", base: base).absoluteString
                == "https://example.com/summary")
        #expect(
            Route.url(forPath: "/settings/account", base: base).absoluteString
                == "https://example.com/settings/account")
        #expect(Route.budget.url == WebApp.url.appendingPathComponent("budget"))
    }

    @Test func navEntriesStandSummaryAloneAndGroupTheRest() {
        let entries = NavEntry.entries(planningActive: false)
        #expect(
            entries == [
                .item(.summary), .group(.plan), .group(.review), .group(.grow), .group(.tax), .group(.settings),
            ])
    }

    @Test func planningSitsBesideSummaryWhilePlanningModeIsOn() {
        let entries = NavEntry.entries(planningActive: true)
        #expect(entries.prefix(2) == [.item(.summary), .item(.planning)])
        #expect(entries.count == 7)
    }

    @Test func everyNavRouteIsReachableOnceInDisplayOrder() {
        let routes = NavEntry.flattened(NavEntry.entries(planningActive: false))
        #expect(routes == Route.allCases.filter { $0.section != nil })
        #expect(Set(routes).count == routes.count)
    }
}
