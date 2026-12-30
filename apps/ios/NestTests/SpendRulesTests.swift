import Foundation
import Testing

@testable import Nest

private func transaction(
    _ id: String, description: String = "Cafe Lune", category: String? = "restaurants-and-cafes",
    status: String = "settled", coveredFrom: String? = nil
) throws -> LedgerTransaction {
    try JSONDecoder().decode(
        LedgerTransaction.self,
        from: Data(
            ReviewFixtures.transaction(
                id, description: description, category: category, status: status, coveredFrom: coveredFrom
            ).utf8))
}

private func line(_ id: String, _ name: String, _ group: BudgetGroup, startsOn: String? = nil, retiredOn: String? = nil)
    -> BudgetLine
{
    BudgetLine(
        allowanceMemberId: nil, amountCents: 100_00, breakdownId: nil, createdAt: "2026-01-01T00:00:00Z",
        destinationAccountId: nil, frequency: .monthly, giftRecipientMemberId: nil, goalId: nil,
        householdId: "h", id: id, intervalCount: nil, isGiftLine: false, lineGroup: group,
        managementUrl: nil, name: name, retiredOn: retiredOn, startsOn: startsOn,
        updatedAt: "2026-01-01T00:00:00Z")
}

private func member(_ id: String, _ name: String, user: String) -> Member {
    Member(
        backfillReviewAnsweredAt: nil, createdAt: "", dateOfBirth: nil, email: nil, householdId: "h", id: id, name: name,
        upConnectedAt: nil, upHistoryStart: nil, upSyncFailedAt: nil, updatedAt: "", userId: user)
}

private func resolution(
    _ id: String, _ target: SpendTarget, reason: SpendResolutionReason = .rule, status: String = "settled",
    rule: String? = nil
) -> SpendResolutionRow {
    SpendResolutionRow(
        transactionId: id, postedAt: "2026-11-20T02:30:00+00:00", status: status, targetKind: target.kind,
        budgetLineId: target.budgetLineId, allowanceMemberId: target.allowanceMemberId, amountCents: 42_50,
        reason: reason, ruleId: rule, ruleVersion: rule == nil ? nil : 1)
}

private func rule(_ id: String, _ target: SpendTarget, order: Int, payee: String? = nil) -> CurrentSpendRule {
    CurrentSpendRule(
        accountIds: nil, allowanceMemberId: target.allowanceMemberId, amountCents: nil,
        amountMaxCents: nil, amountMinCents: nil, budgetLineId: target.budgetLineId, createdAt: nil,
        descriptionMatch: .contains, descriptionPattern: payee ?? id, firstValidFrom: nil, householdId: "h", id: id,
        sortOrder: order, targetKind: target.kind, textPattern: nil, upCategoryIds: nil, validFrom: nil,
        version: 1)
}

private let utc: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Australia/Brisbane")!
    return calendar
}()

private let targets = SpendTargets(
    lines: [
        line("g", "Groceries", .needs), line("r", "Rent", .needs),
        line("old", "Old gym", .wants, retiredOn: "2026-11-01"),
        line("soon", "New gym", .wants, startsOn: "2026-12-01"),
    ],
    allowances: [
        MemberAllowance(
            amountCents: 100_00, createdAt: "", destinationAccountId: nil, frequency: .fortnightly,
            householdId: "h", id: "a1", intervalCount: nil, memberId: "m1", updatedAt: "")
    ],
    members: [member("m1", "Ada", user: "u"), member("m2", "Bo", user: "u2")], userID: "u")

@Suite struct SpendRuleConditionsTests {
    @Test func matchesThePayeeIgnoringCaseByContainsOrEquals() throws {
        let woolies = try transaction("t1", description: "Woolworths Metro")
        #expect(SpendRuleConditions(descriptionPattern: "woolworths", descriptionMatch: .contains).matches(woolies))
        #expect(!SpendRuleConditions(descriptionPattern: "woolworths", descriptionMatch: .equals).matches(woolies))
        #expect(
            SpendRuleConditions(descriptionPattern: "WOOLWORTHS METRO", descriptionMatch: .equals).matches(woolies))
    }

    @Test func matchesACoveredPurchaseOnItsSaver() throws {
        let covered = try transaction("t1", coveredFrom: "saver")
        #expect(SpendRuleConditions(accountIds: ["saver"]).matches(covered))
        #expect(!SpendRuleConditions(accountIds: ["a1"]).matches(covered))
    }

    @Test func andsEveryConditionSet() throws {
        let cafe = try transaction("t1")
        #expect(SpendRuleConditions(upCategoryIds: ["restaurants-and-cafes"], accountIds: ["a1"]).matches(cafe))
        #expect(!SpendRuleConditions(upCategoryIds: ["restaurants-and-cafes"], accountIds: ["a2"]).matches(cafe))
        // The amount is matched as its absolute value: the fixture is -$42.50.
        #expect(SpendRuleConditions(amountCents: 42_50).matches(cafe))
        #expect(SpendRuleConditions(amountMinCents: 40_00, amountMaxCents: 50_00).matches(cafe))
        #expect(!SpendRuleConditions(amountMaxCents: 40_00).matches(cafe))
        // The fixture's Up note is "Brunch".
        #expect(SpendRuleConditions(textPattern: "brunch").matches(cafe))
        #expect(!SpendRuleConditions(textPattern: "dinner").matches(cafe))
    }
}

@Suite struct SpendRuleDraftTests {
    @Test func setsOnlyTheConditionsFilledIn() {
        var draft = SpendRuleDraft()
        #expect(draft.conditions == nil)
        draft.payee = "  Planet Fitness "
        draft.accountIDs = ["b", "a"]
        #expect(
            draft.conditions
                == SpendRuleConditions(
                    descriptionPattern: "Planet Fitness", descriptionMatch: .contains, accountIds: ["a", "b"]))
    }

    @Test func refusesAMissingOrReversedAmount() {
        var draft = SpendRuleDraft()
        draft.payee = "Landlord"
        draft.amountMode = .equals
        #expect(draft.conditions == nil)
        #expect(draft.amountProblem == SpendRuleCopy.amountInvalid)
        draft.amount = "1,850"
        #expect(draft.conditions?.amountCents == 1850_00)
        draft.amountMode = .range
        draft.minimum = "50"
        draft.maximum = "20"
        #expect(draft.amountProblem == SpendRuleCopy.rangeReversed)
        draft.maximum = ""
        #expect(draft.conditions?.amountMinCents == 50_00)
        #expect(draft.conditions?.amountMaxCents == nil)
    }

    @Test func editsARuleAsStored() {
        let rule = CurrentSpendRule(
            accountIds: nil, allowanceMemberId: nil, amountCents: nil, amountMaxCents: 90_00,
            amountMinCents: 10_00, budgetLineId: "g", createdAt: nil, descriptionMatch: .equals,
            descriptionPattern: "Servo", firstValidFrom: nil, householdId: "h", id: "s1", sortOrder: 1,
            targetKind: .budgetLine, textPattern: "milk", upCategoryIds: ["groceries"], validFrom: nil,
            version: 1)
        let draft = SpendRuleDraft(rule)
        #expect(draft.amountMode == .range)
        #expect(draft.minimum == "10.00")
        #expect(draft.maximum == "90.00")
        #expect(draft.conditions == SpendRuleConditions(rule))
    }
}

@Suite struct SpendRuleParamsTests {
    private func json(_ params: some Encodable) throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(params)) as? [String: Any])
    }

    @Test func encodesACreateWithItsTargetConditionsAndBackdate() throws {
        let body = try json(
            SpendRuleParams(
                target: .budgetLine("g"),
                conditions: SpendRuleConditions(descriptionPattern: "Woolworths", descriptionMatch: .contains),
                applyFrom: "2026-07-01"))
        #expect(body["p_target_kind"] as? String == "budget_line")
        #expect(body["p_budget_line_id"] as? String == "g")
        #expect(body["p_description_pattern"] as? String == "Woolworths")
        #expect(body["p_description_match"] as? String == "contains")
        #expect(body["p_apply_from"] as? String == "2026-07-01")
        #expect(body["p_rule_id"] == nil)
        #expect(body["p_retire"] == nil)
        #expect(body["p_amount_cents"] == nil)
    }

    @Test func encodesARetirementPreview() throws {
        let body = try json(SpendRuleParams(ruleID: "s1", applyFrom: "2026-07-01", retire: true))
        #expect(body["p_rule_id"] as? String == "s1")
        #expect(body["p_retire"] as? Bool == true)
        #expect(body["p_target_kind"] == nil)
    }
}

@Suite struct SpendRulesRowsTests {
    @Test func movesATargetsRuleAmongItsOwnKeepingTheOthersInPlace() {
        var rows = SpendRulesRows()
        rows.rules = [
            rule("g1", .budgetLine("g"), order: 1), rule("r1", .budgetLine("r"), order: 2),
            rule("g2", .budgetLine("g"), order: 3), rule("n1", .notBudgeted, order: 4),
        ]
        #expect(rows.rules(for: .budgetLine("g")).map(\.id) == ["g1", "g2"])
        #expect(rows.reordered(moving: "g2", by: -1, within: .budgetLine("g")) == ["g2", "r1", "g1", "n1"])
        #expect(rows.reordered(moving: "g1", by: -1, within: .budgetLine("g")) == nil)
        #expect(rows.reordered(moving: "n1", by: 1, within: .notBudgeted) == nil)
    }

    @Test func movesARuleAcrossTargetsInTheHouseholdsOrder() {
        var rows = SpendRulesRows()
        rows.rules = [rule("g1", .budgetLine("g"), order: 1), rule("b1", .budgetLine("r"), order: 2)]
        #expect(rows.reordered(moving: "b1", by: -1) == ["b1", "g1"])
        #expect(rows.reordered(moving: "g1", by: -1) == nil)
        #expect(rows.reordered(moving: "b1", by: 1) == nil)
    }

    @Test func putsARuleJustAheadOfTheEarliestOfSomeRules() {
        let order = ["a", "b", "c", "d"]
        #expect(SpendRulesRows.order(order, putting: "d", aheadOf: ["c", "b"]) == ["a", "d", "b", "c"])
        #expect(SpendRulesRows.order(order, putting: "a", aheadOf: ["c"]) == nil)
        #expect(SpendRulesRows.order(order, putting: "d", aheadOf: []) == nil)
    }
}

@Suite struct SpendRuleMatchesTests {
    /// A butcher's and a grocer's spend, the butcher's caught by a Rent rule.
    private func content(
        rules: [CurrentSpendRule] = [rule("r1", .budgetLine("r"), order: 1, payee: "Butcher")],
        resolutions: [SpendResolutionRow]? = nil, lines: [BudgetLine] = []
    ) throws -> SpendRulesContent {
        var rows = SpendRulesRows()
        rows.rules = rules
        rows.lines = [line("g", "Groceries", .needs), line("r", "Rent", .needs)] + lines
        rows.transactions = [
            try transaction("t1", description: "Butcher Bros", category: "groceries"),
            try transaction("t2", description: "Woolworths", category: "groceries"),
        ]
        rows.resolutions =
            resolutions ?? [
                resolution("t1", .budgetLine("r"), rule: "r1"), resolution("t2", .notBudgeted, reason: .default),
            ]
        return SpendRulesContent(
            rows: rows, target: .budgetLine("g"), targets: targets, today: "2026-12-02", calendar: utc)
    }

    private let groceries = SpendRuleConditions(upCategoryIds: ["groceries"])

    @Test func headsThePreviewWithWhatTheRuleWouldCount() {
        #expect(SpendRuleMatch.heading(1) == "Would count 1 transaction from the last 90 days here")
        #expect(SpendRuleMatch.heading(3) == "Would count 3 transactions from the last 90 days here")
    }

    @Test func leavesANewRuleWhatARuleAheadTakes() throws {
        #expect(try content().matches(groceries).map(\.id) == ["t2"])
    }

    @Test func namesTheRulesAheadAndCountsWhatTheyTakeOnceAhead() throws {
        let content = try content()
        let ahead = content.rulesAhead(groceries)
        #expect(ahead.rules.map(\.id) == ["r1"])
        #expect(ahead.rules.first?.target == "Rent")
        #expect(ahead.rules.first?.conditions == ["Payee contains “Butcher”"])
        #expect(ahead.count == 1)
        #expect(ahead.heading == "A rule ahead takes 1 transaction it matches:")
        #expect(content.matches(groceries, aheadOf: ["r1"]).map(\.id) == ["t1", "t2"])
        #expect(content.rulesAhead(SpendRuleConditions(descriptionPattern: "Woolworths")).rules.isEmpty)
    }

    @Test func leavesAnEditedRuleOnlyWhatTheRulesBeforeItTake() throws {
        let rules = [
            rule("g1", .budgetLine("g"), order: 1, payee: "Woolworths"),
            rule("r1", .budgetLine("r"), order: 2, payee: "Butcher"),
        ]
        let content = try content(
            rules: rules,
            resolutions: [
                resolution("t1", .budgetLine("r"), rule: "r1"), resolution("t2", .budgetLine("g"), rule: "g1"),
            ])
        #expect(content.matches(groceries, editing: "g1").map(\.id) == ["t1", "t2"])
        #expect(content.matches(groceries, editing: "g1").first?.detail == "20 Nov 2026 · now Rent")
        #expect(content.matches(groceries).map(\.id).isEmpty)
    }

    @Test func leavesWhatAMemberSentSomewhereOrSplit() throws {
        let content = try content(
            rules: [],
            resolutions: [
                resolution("t1", .budgetLine("r"), reason: .memberChoice),
                resolution("t1", .notBudgeted, reason: .memberChoice),
                resolution("t2", .budgetLine("r"), reason: .confirmedSuggestion),
            ])
        #expect(content.matches(groceries).isEmpty)
    }

    @Test func leavesWhatACoMembersPrivateRuleTakesAheadOfIt() throws {
        let content = try content(
            rules: [rule("g1", .budgetLine("g"), order: 1, payee: "Woolworths")],
            resolutions: [resolution("t1", .allowance("m2")), resolution("t2", .allowance("m2"))])
        // Every rule is ahead of a new one.
        #expect(content.matches(groceries).isEmpty)
        // It beat the edited rule where that rule's saved conditions match.
        #expect(content.matches(groceries, editing: "g1").map(\.id) == ["t1"])
    }

    @Test func aRuleAheadTakesNothingOutsideItsItemsLifespan() throws {
        let content = try content(
            rules: [rule("o1", .budgetLine("old"), order: 1, payee: "Butcher")],
            lines: [line("old", "Old gym", .wants, retiredOn: "2026-11-01")])
        #expect(content.matches(groceries).map(\.id) == ["t1", "t2"])
    }
}

@Suite struct SpendTargetsTests {
    @Test func namesEachTarget() {
        #expect(targets.name(.budgetLine("g")) == "Groceries")
        #expect(targets.name(.allowance("m1")) == "Your allowance")
        #expect(targets.name(.allowance("m2")) == BudgetPresentation.allowanceName("Bo"))
        #expect(targets.name(.notBudgeted) == "Not budgeted")
    }

    @Test func offersTheItemsLiveThatDayTheOwnAllowanceAndNotBudgeted() {
        let sections = targets.choices(on: "2026-11-20")
        #expect(sections.map(\.title) == ["Needs", "Other"])
        #expect(sections[0].choices.map(\.name) == ["Groceries", "Rent"])
        #expect(sections[1].choices.map(\.target) == [.allowance("m1"), .notBudgeted])
        #expect(targets.choices(on: "2026-10-20").map(\.title).contains("Wants"))
    }

    @Test func saysWhereATransactionCountsAndWhy() throws {
        let cafe = try transaction("t1", status: "pending")
        let counts = try #require(
            CountsToward(
                cafe, resolution: [resolution("t1", .budgetLine("g"), status: "pending")], targets: targets,
                calendar: utc))
        #expect(counts.summary == "Counts toward Groceries")
        #expect(counts.detail == "By a rule · Counts while pending")
        #expect(!counts.isChosen)
        #expect(counts.current == .budgetLine("g"))

        let chosen = try #require(
            CountsToward(
                cafe, resolution: [resolution("t1", .notBudgeted, reason: .memberChoice)], targets: targets,
                calendar: utc))
        #expect(chosen.name == "Not budgeted")
        #expect(chosen.detail == "Chosen by hand")
        #expect(chosen.isChosen)

        let split = try #require(
            CountsToward(
                cafe, resolution: [resolution("t1", .budgetLine("g")), resolution("t1", .budgetLine("r"))],
                targets: targets, calendar: utc))
        #expect(split.name == "Split")
        #expect(split.current == nil)

        let caught = try #require(
            CountsToward(
                cafe, resolution: [resolution("t1", .budgetLine("g"), reason: .itemDetails)], targets: targets,
                calendar: utc))
        #expect(caught.detail == "Matches the item’s details")
        #expect(!caught.isChosen)

        #expect(CountsToward(cafe, resolution: [], targets: targets, calendar: utc) == nil)
    }

    @Test func aRefusedChoiceShowsItsFixedCopy() {
        #expect(
            CountsToward.failure(NestError(.server, refusal: "spend_target_inactive"))
                == "That item isn’t live on the day this was paid. Pick another.")
    }
}

@MainActor
@Suite struct SpendRulesViewModelTests {
    private final class Server: @unchecked Sendable {
        var rules = "[]"
        var itemRules = "[]"
        var preview = "[]"
        var households = "[]"
        var failing: Set<String> = []
        private let lock = NSLock()
        private var recorded: [(path: String, body: [String: Any])] = []
        var requests: [(path: String, body: [String: Any])] { lock.withLock { recorded } }

        func respond(_ request: URLRequest) -> (Int, String) {
            let path = request.url!.lastPathComponent
            let json = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) }
            lock.withLock { recorded.append((path, (json as? [String: Any]) ?? [:])) }
            if failing.contains(path) { return (500, "{}") }
            switch path {
            case "current_spend_rules": return (200, rules)
            case "item_spend_rules": return (200, itemRules)
            case "transactions":
                return (
                    200,
                    "[\(ReviewFixtures.transaction("t1", description: "Woolworths")),\(ReviewFixtures.transaction("t2"))]"
                )
            case "spend_resolution":
                return (
                    200,
                    """
                    [{"transaction_id":"t1","posted_at":"2026-11-20T02:30:00+00:00","status":"settled",\
                    "target_kind":"not_budgeted","budget_line_id":null,"allowance_member_id":null,\
                    "amount_cents":4250,"reason":"default","rule_id":null,"rule_version":null}]
                    """
                )
            case "preview_spend_rule": return (200, preview)
            case "create_spend_rule": return (200, "\"s9\"")
            case "households": return (200, households)
            default: return (200, "[]")
            }
        }
    }

    private func model(
        _ server: Server, target: SpendTarget = .budgetLine("g"), calendar: Calendar = utc
    ) -> SpendRulesViewModel {
        SpendRulesViewModel(
            target: target, data: data(server), now: { Date(timeIntervalSince1970: 1_795_395_600) },
            calendar: calendar)
    }

    private func data(_ server: Server) -> NestData {
        NestData(
            api: SupabaseAPI(
                baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a", accessToken: { "t" },
                send: { request in
                    let (status, body) = server.respond(request)
                    return (
                        Data(body.utf8),
                        HTTPURLResponse(
                            url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
                }),
            cache: RowCache(
                directory: FileManager.default.temporaryDirectory
                    .appendingPathComponent("SpendRulesTests-\(UUID().uuidString)")),
            userID: { "u" })
    }

    @Test func listsTheTargetsRulesAndPreviewsTheRecentSpendADraftMatches() async throws {
        let server = Server()
        server.rules = """
            [{"id":"s1","household_id":"h","target_kind":"budget_line","budget_line_id":"g",\
            "allowance_member_id":null,"created_at":null,"version":1,"valid_from":null,\
            "first_valid_from":"2026-07-01T00:00:00+10:00","sort_order":1,\
            "description_pattern":"Woolworths","description_match":"contains","up_category_ids":null,\
            "account_ids":null,"amount_cents":null,"amount_min_cents":null,"amount_max_cents":null,\
            "text_pattern":null},\
            {"id":"s2","household_id":"h","target_kind":"not_budgeted","budget_line_id":null,\
            "allowance_member_id":null,"created_at":null,"version":1,"valid_from":null,\
            "first_valid_from":null,"sort_order":2,"description_pattern":"Charity",\
            "description_match":"contains","up_category_ids":null,"account_ids":null,\
            "amount_cents":null,"amount_min_cents":null,"amount_max_cents":null,"text_pattern":null}]
            """
        let model = model(server)
        await model.load()

        let content = try #require(model.state.value)
        #expect(content.rules.map(\.id) == ["s1"])
        #expect(content.rules.first?.conditions == ["Payee contains “Woolworths”"])
        #expect(content.rules.first?.since == "Applies from 1 Jul 2026")
        let matches = content.matches(
            SpendRuleConditions(descriptionPattern: "woolworths", descriptionMatch: .contains), editing: "s1")
        // t2 has no resolution, so it is not spend in the window.
        #expect(matches.map(\.id) == ["t1"])
        #expect(matches.first?.detail == "20 Nov 2026 · now Not budgeted")
        let since = try #require(server.requests.first { $0.path == "spend_resolution" })
        #expect(since.body["p_start"] as? String == "2026-08-25")
    }

    @Test func listsTheItemsOwnRuleReadOnlyFromItsDetails() async throws {
        let server = Server()
        server.itemRules = """
            [{"budget_line_id":"g","household_id":"h","description_pattern":"Groceries","amount_cents":10000,\
            "amount_min_cents":9000,"amount_max_cents":11000,"account_id":"acc","allowance_member_id":null,\
            "starts_on":"2026-12-01","retired_on":null},\
            {"budget_line_id":"r","household_id":"h","description_pattern":"Rent","amount_cents":200000,\
            "amount_min_cents":180000,"amount_max_cents":220000,"account_id":null,"allowance_member_id":null,\
            "starts_on":"2026-01-01","retired_on":null}]
            """
        let content = try await loaded(model(server))
        let rule = try #require(content.itemRule)
        #expect(
            rule.conditions == [
                "Payee contains “Groceries”", "Account is an account", "Amount is $90.00 to $110.00",
            ])
        #expect(rule.lifespan == "Starts 1 Dec 2026")
        #expect(try await loaded(model(server, target: .budgetLine("r"))).itemRule?.lifespan == nil)
        #expect(try await loaded(model(server, target: .notBudgeted)).itemRule == nil)
    }

    private func loaded(_ model: SpendRulesViewModel) async throws -> SpendRulesContent {
        await model.load()
        return try #require(model.state.value)
    }

    @Test func datesARuleInTheHouseholdsTimezoneNotTheDevices() async throws {
        let server = Server()
        server.households = """
            [{"id":"h","name":"Home","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z",\
            "invite_code":null,"invite_code_expires_at":null,"pay_account_id":null,\
            "timezone":"Australia/Sydney"}]
            """
        // Backdated to 1 Jan: midnight in Sydney, still 31 Dec in Brisbane.
        server.rules = """
            [{"id":"s1","household_id":"h","target_kind":"budget_line","budget_line_id":"g",\
            "allowance_member_id":null,"created_at":null,"version":1,"valid_from":null,\
            "first_valid_from":"2025-12-31T13:00:00+00:00","sort_order":1,\
            "description_pattern":"Woolworths","description_match":"contains","up_category_ids":null,\
            "account_ids":null,"amount_cents":null,"amount_min_cents":null,"amount_max_cents":null,\
            "text_pattern":null}]
            """
        var brisbane = Calendar(identifier: .gregorian)
        brisbane.timeZone = TimeZone(identifier: "Australia/Brisbane")!
        let model = model(server, calendar: brisbane)
        await model.load()

        let content = try #require(model.state.value)
        #expect(content.rules.first?.since == "Applies from 1 Jan 2026")
        #expect(content.calendar.timeZone.identifier == "Australia/Sydney")
    }

    @Test func createsARuleForItsTargetAndReloads() async throws {
        let server = Server()
        let model = model(server)
        await model.load()
        try await model.create(SpendRuleConditions(amountCents: 1850_00), applyFrom: nil)
        let create = try #require(server.requests.first { $0.path == "create_spend_rule" })
        #expect(create.body["p_target_kind"] as? String == "budget_line")
        #expect(create.body["p_budget_line_id"] as? String == "g")
        #expect(create.body["p_amount_cents"] as? Int == 1850_00)
        #expect(server.requests.filter { $0.path == "current_spend_rules" }.count == 2)
    }

    @Test func previewsWhatABackdatedChangeWouldMove() async throws {
        let server = Server()
        server.preview = """
            [{"transaction_id":"t1","posted_at":"2026-11-20T02:30:00+00:00","status":"settled",\
            "amount_cents":4250,"from_target_kind":"not_budgeted","from_budget_line_id":null,\
            "from_allowance_member_id":null,"from_reason":"default","to_target_kind":"budget_line",\
            "to_budget_line_id":"g","to_allowance_member_id":null,"to_reason":"rule","to_rule_id":"s9"}]
            """
        let model = model(server)
        await model.load()
        let moves = try await model.preview(
            id: nil, SpendRuleConditions(descriptionPattern: "Woolworths", descriptionMatch: .contains),
            applyFrom: "2026-07-01")
        #expect(moves.map(\.to) == [.budgetLine("g")])
        let preview = try #require(server.requests.first { $0.path == "preview_spend_rule" })
        #expect(preview.body["p_target_kind"] as? String == "budget_line")
        #expect(preview.body["p_apply_from"] as? String == "2026-07-01")
        #expect(server.requests.allSatisfy { $0.path != "create_spend_rule" })
    }

    @Test func retiresARuleFromADay() async throws {
        let server = Server()
        let model = model(server)
        try await model.retire(id: "s1", applyFrom: "2026-07-01")
        let delete = try #require(server.requests.first { $0.path == "delete_spend_rule" })
        #expect(delete.body["p_rule_id"] as? String == "s1")
        #expect(delete.body["p_apply_from"] as? String == "2026-07-01")
    }

    @Test func aRefusedReorderShowsItsFixedCopy() async {
        let server = Server()
        server.rules = """
            [{"id":"s1","household_id":"h","target_kind":"budget_line","budget_line_id":"g",\
            "allowance_member_id":null,"created_at":null,"version":1,"valid_from":null,\
            "first_valid_from":null,"sort_order":1,"description_pattern":"A","description_match":"contains",\
            "up_category_ids":null,"account_ids":null,"amount_cents":null,"amount_min_cents":null,\
            "amount_max_cents":null,"text_pattern":null},\
            {"id":"s2","household_id":"h","target_kind":"budget_line","budget_line_id":"g",\
            "allowance_member_id":null,"created_at":null,"version":1,"valid_from":null,\
            "first_valid_from":null,"sort_order":2,"description_pattern":"B","description_match":"contains",\
            "up_category_ids":null,"account_ids":null,"amount_cents":null,"amount_min_cents":null,\
            "amount_max_cents":null,"text_pattern":null}]
            """
        server.failing = ["reorder_spend_rules"]
        let model = model(server)
        await model.load()
        await model.move(id: "s2", by: -1)
        let reorder = server.requests.first { $0.path == "reorder_spend_rules" }
        #expect(reorder?.body["p_rule_ids"] as? [String] == ["s2", "s1"])
        #expect(model.moveFailure == SpendRuleCopy.moveFailed)
    }

    @Test func putsANewRuleAheadOfTheRulesThatTakeItsSpend() async throws {
        let server = Server()
        server.rules = "[\(Self.rule("s1", target: "budget_line", line: "r"))]"
        let model = model(server)
        await model.load()
        try await model.create(SpendRuleConditions(amountCents: 1850_00), applyFrom: nil, aheadOf: ["s1"])
        let reorder = try #require(server.requests.first { $0.path == "reorder_spend_rules" })
        #expect(reorder.body["p_rule_ids"] as? [String] == ["s9", "s1"])
        #expect(model.moveFailure == nil)
    }

    @Test func putsAnEditedRuleAheadWithoutRewritingUnchangedConditions() async throws {
        let server = Server()
        server.rules =
            "[\(Self.rule("s1", target: "budget_line", line: "r")),\(Self.rule("s2", target: "budget_line", line: "g"))]"
        let model = model(server)
        await model.load()
        try await model.update(
            id: "s2", SpendRuleConditions(descriptionPattern: "s2", descriptionMatch: .contains), applyFrom: nil,
            aheadOf: ["s1"])
        #expect(server.requests.allSatisfy { $0.path != "update_spend_rule" })
        let reorder = try #require(server.requests.first { $0.path == "reorder_spend_rules" })
        #expect(reorder.body["p_rule_ids"] as? [String] == ["s2", "s1"])
    }

    @Test func theRuleOrderMovesARuleAcrossTargets() async throws {
        let server = Server()
        server.rules =
            "[\(Self.rule("s1", target: "budget_line", line: "g")),\(Self.rule("s2", target: "not_budgeted", line: nil))]"
        let order = SpendRuleOrderViewModel(data: data(server))
        await order.load()
        let content = try #require(order.state.value)
        #expect(content.rules.map(\.target) == ["A budget item", "Not budgeted"])
        #expect(content.rules.first?.conditions == ["Payee contains “s1”"])
        await order.move(id: "s2", by: -1)
        let reorder = try #require(server.requests.first { $0.path == "reorder_spend_rules" })
        #expect(reorder.body["p_rule_ids"] as? [String] == ["s2", "s1"])
        #expect(order.moveFailure == nil)
    }

    private static func rule(_ id: String, target: String, line: String?) -> String {
        """
        {"id":"\(id)","household_id":"h","target_kind":"\(target)","budget_line_id":\(line.map { "\"\($0)\"" } ?? "null"),\
        "allowance_member_id":null,"created_at":null,"version":1,"valid_from":null,"first_valid_from":null,\
        "sort_order":1,"description_pattern":"\(id)","description_match":"contains","up_category_ids":null,\
        "account_ids":null,"amount_cents":null,"amount_min_cents":null,"amount_max_cents":null,"text_pattern":null}
        """
    }
}
