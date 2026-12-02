import Foundation
import Testing

@testable import Nest

private func transaction(_ id: String, description: String = "Cafe Lune") throws -> LedgerTransaction {
    try JSONDecoder().decode(
        LedgerTransaction.self, from: Data(ReviewFixtures.transaction(id, description: description).utf8))
}

private func line(_ id: String, _ name: String, startsOn: String? = nil, retiredOn: String? = nil) -> BudgetLine {
    BudgetLine(
        allowanceMemberId: nil, amountCents: 100_00, breakdownId: nil, createdAt: "2026-01-01T00:00:00Z",
        destinationAccountId: nil, frequency: .monthly, giftRecipientMemberId: nil, goalId: nil,
        householdId: "h", id: id, intervalCount: nil, isGiftLine: false, lineGroup: .needs,
        managementUrl: nil, name: name, retiredOn: retiredOn, startsOn: startsOn,
        updatedAt: "2026-01-01T00:00:00Z")
}

private func rule(_ pattern: String, target: SpendTarget = .budgetLine("g")) -> CurrentSpendRule {
    CurrentSpendRule(
        accountIds: nil, allowanceMemberId: target.allowanceMemberId, amountCents: nil, amountMaxCents: nil,
        amountMinCents: nil, budgetLineId: target.budgetLineId, createdAt: nil, descriptionMatch: .contains,
        descriptionPattern: pattern, firstValidFrom: nil, householdId: "h", id: "r-\(pattern)", sortOrder: 0,
        targetKind: target.kind, textPattern: nil, upCategoryIds: nil, validFrom: nil, version: 1)
}

private func choice(_ payee: String, _ target: SpendTarget, _ count: Int) -> PayeeChoiceRow {
    PayeeChoiceRow(
        payee: payee, targetKind: target.kind, budgetLineId: target.budgetLineId,
        allowanceMemberId: target.allowanceMemberId, choiceCount: count)
}

private func spend(
    _ payee: String, _ target: SpendTarget, _ reason: SpendResolutionReason, cents: Int, count: Int = 1,
    description: String? = nil
) -> PayeeSpendRow {
    PayeeSpendRow(
        payee: payee.lowercased(), description: description ?? payee, targetKind: target.kind,
        budgetLineId: target.budgetLineId, allowanceMemberId: target.allowanceMemberId, reason: reason,
        spentCents: cents, transactionCount: count)
}

private let targets = SpendTargets(
    lines: [line("g", "Groceries"), line("r", "Rent"), line("old", "Old gym", retiredOn: "2026-11-01")],
    allowances: [], members: [], currentMemberID: nil)

private let today = "2026-12-01"

@Suite struct PayeeTests {
    @Test func comparesPayeesTrimmedIgnoringCase() {
        #expect(Payee.name("  Woolworths 1234 ") == "Woolworths 1234")
        #expect(Payee.key("  Woolworths 1234 ") == "woolworths 1234")
        #expect(Payee.key("   ") == nil)
        #expect(
            Payee.conditions("Woolworths")
                == SpendRuleConditions(descriptionPattern: "Woolworths", descriptionMatch: .equals))
    }

    @Test func movesByCalendarMonthsClampingTheDay() {
        #expect(SpendDates.adding(months: -3, to: "2026-12-01") == "2026-09-01")
        #expect(SpendDates.adding(months: -3, to: "2026-05-31") == "2026-02-28")
        #expect(SpendDates.adding(months: -3, to: "2027-02-15") == "2026-11-15")
    }
}

@Suite struct PayeeHistoryTests {
    @Test func aPayeeNoRuleOrChoiceHasPlacedIsNewWhileItCountsAutomatically() throws {
        let cafe = try transaction("t1")
        let unnamed = try transaction("t2", description: " ")
        func prompt(_ transaction: LedgerTransaction, _ reason: SpendResolutionReason) -> PayeePrompt? {
            PayeeHistory().prompt(for: transaction, reason: reason, targets: targets, today: today)
        }
        #expect(prompt(cafe, .default) == .newPayee(payee: "Cafe Lune"))
        #expect(prompt(cafe, .suggestion) == .newPayee(payee: "Cafe Lune"))
        #expect(prompt(cafe, .rule) == nil)
        #expect(prompt(cafe, .itemDetails) == nil, "an item's own details place the payee")
        #expect(prompt(unnamed, .default) == nil)
    }

    @Test func aPayeeAMemberPlacedBeforeIsNotNew() throws {
        let history = PayeeHistory(choices: [choice("cafe lune", .budgetLine("g"), 1)])
        #expect(history.prompt(for: try transaction("t1"), reason: .default, targets: targets, today: today) == nil)
    }

    @Test func aPayeeARuleCatchesRaisesNothing() throws {
        let history = PayeeHistory(
            choices: [choice("cafe lune", .budgetLine("g"), 5)], rules: [rule("cafe", target: .budgetLine("r"))])
        let cafe = try transaction("t1")
        #expect(history.prompt(for: cafe, reason: .memberChoice, targets: targets, today: today) == nil)
        #expect(
            PayeeHistory(rules: [rule("cafe")]).prompt(for: cafe, reason: .default, targets: targets, today: today)
                == nil)
    }

    @Test func suggestsARuleOnceEveryChoiceSendsThePayeeToOneTarget() throws {
        let cafe = try transaction("t1")
        let history = PayeeHistory(choices: [choice("cafe lune", .budgetLine("g"), 3)])
        #expect(
            history.prompt(for: cafe, reason: .memberChoice, targets: targets, today: today)
                == .suggestRule(payee: "Cafe Lune", target: .budgetLine("g"), name: "Groceries", count: 3))
        #expect(
            PayeeHistory(choices: [choice("cafe lune", .budgetLine("g"), 2)])
                .prompt(for: cafe, reason: .memberChoice, targets: targets, today: today) == nil)
        #expect(
            PayeeHistory(choices: [choice("cafe lune", .budgetLine("g"), 3), choice("cafe lune", .notBudgeted, 1)])
                .prompt(for: cafe, reason: .memberChoice, targets: targets, today: today) == nil)
    }

    @Test func suggestsNothingSetAsideOrTowardAnItemNotLiveToday() throws {
        let cafe = try transaction("t1")
        let dismissed = PayeeHistory(
            choices: [choice("cafe lune", .budgetLine("g"), 3)],
            dismissed: [PayeeHistory.dismissalKey("cafe lune", .budgetLine("g"))])
        #expect(dismissed.prompt(for: cafe, reason: .memberChoice, targets: targets, today: today) == nil)
        let retired = PayeeHistory(choices: [choice("cafe lune", .budgetLine("old"), 4)])
        #expect(retired.prompt(for: cafe, reason: .memberChoice, targets: targets, today: today) == nil)
    }

    @Test func countsTowardCarriesThePromptAndThePostingDay() throws {
        let cafe = try transaction("t1")
        let resolution = SpendResolutionRow(
            transactionId: "t1", postedAt: "2026-11-20T02:30:00+00:00", status: "settled", targetKind: .notBudgeted,
            budgetLineId: nil, allowanceMemberId: nil, amountCents: 42_50, reason: .default, ruleId: nil,
            ruleVersion: nil)
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        let counts = try #require(
            targets.countsToward(
                [cafe], resolutions: [resolution], history: PayeeHistory(), today: today, calendar: utc)["t1"])
        #expect(counts.isNewPayee)
        #expect(counts.postedOn == "2026-11-20")
        let none = try #require(targets.countsToward([cafe], resolutions: [resolution], calendar: utc)["t1"])
        #expect(none.prompt == nil)
    }

    @Test func remembersSetAsideSuggestions() throws {
        let defaults = try #require(UserDefaults(suiteName: "PayeeHistoryTests-\(UUID().uuidString)"))
        let dismissals = RuleSuggestionDismissals(defaults: defaults)
        dismissals.dismiss(payee: " Cafe Lune ", target: .budgetLine("g"))
        #expect(dismissals.all == [PayeeHistory.dismissalKey("cafe lune", .budgetLine("g"))])
        #expect(RuleSuggestionDismissals(defaults: defaults).all.count == 1)
    }
}

@Suite struct PayeeSetupPresentationTests {
    @Test func listsPayeesStillCountingAutomaticallyLargestFirstAndThoseRulesPlaceApart() {
        let rows = PayeeSetupRows(
            payees: [
                spend("Cafe Lune", .notBudgeted, .default, cents: 30_00, count: 3),
                spend("J Smith", .budgetLine("r"), .rule, cents: 2_000_00),
                spend("Woolworths", .budgetLine("g"), .memberChoice, cents: 150_00, count: 2),
                spend("Woolworths", .notBudgeted, .default, cents: 40_00, description: "WOOLWORTHS"),
                spend("Refunded", .notBudgeted, .default, cents: -5_00),
            ],
            lines: targets.lines)
        let presentation = PayeeSetupPresentation(
            rows: rows, targets: targets, history: PayeeHistory(), today: today)

        #expect(presentation.toSort.map(\.payee) == ["Woolworths", "Cafe Lune"])
        let woolies = presentation.toSort[0]
        #expect(woolies.spentCents == 190_00)
        #expect(woolies.detail == "3 payments · Counts toward 2 places · Mixed")
        #expect(woolies.current == nil)
        #expect(presentation.toSort[1].detail == "3 payments · Counts toward Not budgeted · By default")
        #expect(presentation.sorted.map(\.payee) == ["J Smith"])
        #expect(presentation.sorted[0].detail == "1 payment · Counts toward Rent · By a rule")
        #expect(presentation.choices.flatMap(\.choices).map(\.name) == ["Groceries", "Rent", "Not budgeted"])
    }

    @Test func offersTheRuleMembersChoicesSuggest() {
        let rows = PayeeSetupRows(payees: [spend("Cafe Lune", .notBudgeted, .default, cents: 9_00)])
        let history = PayeeHistory(choices: [choice("cafe lune", .budgetLine("g"), 3)])
        let presentation = PayeeSetupPresentation(rows: rows, targets: targets, history: history, today: today)
        #expect(
            presentation.toSort[0].suggestion
                == RuleSuggestion(target: .budgetLine("g"), name: "Groceries", count: 3))
    }
}

@MainActor
@Suite struct PayeeSetupViewModelTests {
    private final class Server: @unchecked Sendable {
        var payees = "[]"
        var choices = "[]"
        var lines = ReviewFixtures.budgetLines
        var failing: Set<String> = []
        private let lock = NSLock()
        private var recorded: [(path: String, body: [String: Any])] = []
        var requests: [(path: String, body: [String: Any])] { lock.withLock { recorded } }

        func respond(_ request: URLRequest) -> (Int, String) {
            let path = request.url!.path.split(separator: "/").last.map(String.init) ?? ""
            let json = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) }
            lock.withLock { recorded.append((path, (json as? [String: Any]) ?? [:])) }
            if failing.contains(path) { return (400, #"{"code":"P0001","message":"spend_target_inactive"}"#) }
            switch path {
            case "payee_spend": return (200, payees)
            case "payee_spend_choices": return (200, choices)
            case "budget_line": return (200, lines)
            default: return (200, "[]")
            }
        }
    }

    private func makeModel(_ server: Server) throws -> PayeeSetupViewModel {
        let data = NestData(
            api: SupabaseAPI(
                baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a", accessToken: { "t" },
                send: { request in
                    let (status, body) = server.respond(request)
                    return (
                        Data(body.utf8),
                        HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
                }),
            cache: RowCache(
                directory: FileManager.default.temporaryDirectory
                    .appendingPathComponent("PayeeSetupTests-\(UUID().uuidString)")),
            userID: { "u" })
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        let defaults = try #require(UserDefaults(suiteName: "PayeeSetupTests-\(UUID().uuidString)"))
        return PayeeSetupViewModel(
            data: data, now: { Date(timeIntervalSince1970: 1_796_083_200) },  // 2026-12-01 UTC
            calendar: utc, dismissals: RuleSuggestionDismissals(defaults: defaults))
    }

    private let cafe = """
        [{"payee":"cafe lune","description":"Cafe Lune","target_kind":"not_budgeted","budget_line_id":null,\
        "allowance_member_id":null,"reason":"default","spent_cents":900,"transaction_count":1}]
        """

    @Test func readsThreeMonthsOfPayeesAndTheirChoices() async throws {
        let server = Server()
        server.payees = cafe
        server.choices = """
            [{"payee":"cafe lune","target_kind":"budget_line","budget_line_id":"g",\
            "allowance_member_id":null,"choice_count":3}]
            """
        let model = try makeModel(server)
        await model.load()

        let read = try #require(server.requests.first { $0.path == "payee_spend" })
        #expect(read.body["p_start"] as? String == "2026-09-01")
        let choices = try #require(server.requests.first { $0.path == "payee_spend_choices" })
        #expect(choices.body["p_payees"] as? [String] == ["cafe lune"])
        let row = try #require(model.state.value?.toSort.first)
        #expect(row.payee == "Cafe Lune")
        #expect(row.suggestion?.name == "Groceries")
    }

    @Test func sendsAPayeeAsAnExactRuleBackdatedOverTheWindow() async throws {
        let server = Server()
        server.payees = cafe
        let model = try makeModel(server)
        await model.load()

        #expect(await model.send("Cafe Lune", to: .budgetLine("g")) == nil)
        let create = try #require(server.requests.first { $0.path == "create_spend_rule" })
        #expect(create.body["p_target_kind"] as? String == "budget_line")
        #expect(create.body["p_budget_line_id"] as? String == "g")
        #expect(create.body["p_description_pattern"] as? String == "Cafe Lune")
        #expect(create.body["p_description_match"] as? String == "equals")
        #expect(create.body["p_apply_from"] as? String == "2026-09-01")
    }

    @Test func aRuleTowardAnItemStartingLaterAppliesFromItsStart() async throws {
        let server = Server()
        server.payees = cafe
        server.lines = ReviewFixtures.budgetLines.replacingOccurrences(
            of: #""starts_on":null"#, with: #""starts_on":"2026-10-15""#)
        let model = try makeModel(server)
        await model.load()

        _ = await model.send("Cafe Lune", to: .budgetLine("g"))
        let create = try #require(server.requests.first { $0.path == "create_spend_rule" })
        #expect(create.body["p_apply_from"] as? String == "2026-10-15")
    }

    @Test func aRefusedRuleReturnsItsFixedCopy() async throws {
        let server = Server()
        server.failing = ["create_spend_rule"]
        let model = try makeModel(server)
        await model.load()
        #expect(await model.send("Cafe Lune", to: .budgetLine("g")) == "This item has stopped by that day.")
    }

    @Test func settingASuggestionAsideHidesIt() async throws {
        let server = Server()
        server.payees = cafe
        server.choices = """
            [{"payee":"cafe lune","target_kind":"budget_line","budget_line_id":"g",\
            "allowance_member_id":null,"choice_count":3}]
            """
        let model = try makeModel(server)
        await model.load()
        await model.dismissSuggestion("Cafe Lune", target: .budgetLine("g"))
        #expect(model.state.value?.toSort.first?.suggestion == nil)
    }
}
