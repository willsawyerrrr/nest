import Foundation
import Testing

@testable import Nest

private enum Fixtures {
    static let stamp = "\"created_at\":\"2026-01-01T00:00:00Z\",\"updated_at\":\"2026-01-01T00:00:00Z\""
    static let member =
        "[{\"id\":\"m1\",\"household_id\":\"h\",\"user_id\":\"u\",\"name\":\"Will\",\"email\":null,\"date_of_birth\":null,\"up_connected_at\":null,\"up_sync_failed_at\":null,\(stamp)}]"
    static let deduction =
        "[{\"id\":\"d1\",\"household_id\":\"h\",\"member_id\":\"m1\",\"financial_year\":2027,\"description\":\"Laptop\",\"amount_cents\":60000,\"full_amount_cents\":100000,\"work_use_percent\":60,\"deduction_date\":\"2026-08-01\",\"basis\":\"amount\",\"category\":\"work_expense\",\"distance_km\":null,\"work_from_home_hours\":null,\"group_id\":null,\(stamp)}]"
    static let group =
        "[{\"id\":\"g1\",\"household_id\":\"h\",\"member_id\":\"m1\",\"financial_year\":2027,\"kind\":\"standard\",\"name\":\"Trip\",\(stamp)}]"
    static let receipt =
        "[{\"id\":\"r1\",\"household_id\":\"h\",\"deduction_id\":\"d1\",\"storage_path\":\"h/d1/x.pdf\",\"created_at\":\"2026-01-01T00:00:00Z\"}]"
}

@MainActor
@Suite struct DeductionsViewModelTests {
    private final class Server: @unchecked Sendable {
        var bodies: [String: String] = [
            "members": Fixtures.member, "deduction": Fixtures.deduction,
            "deduction_group": Fixtures.group, "deduction_receipt": Fixtures.receipt,
        ]
        var failing: Set<String> = []
        private let lock = NSLock()
        private var recorded: [URLRequest] = []
        var requests: [URLRequest] { lock.withLock { recorded } }
        func record(_ request: URLRequest) { lock.withLock { recorded.append(request) } }
    }

    private func makeData(_ server: Server, directory: URL) -> NestData {
        NestData(
            api: SupabaseAPI(
                baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a",
                accessToken: { "t" },
                send: { request in
                    server.record(request)
                    let table = request.url!.path.split(separator: "/").last.map(String.init) ?? ""
                    let failed = server.failing.contains(table)
                    return (
                        Data((failed ? "{}" : server.bodies[table] ?? "[]").utf8),
                        HTTPURLResponse(
                            url: request.url!, statusCode: failed ? 500 : 200, httpVersion: nil,
                            headerFields: nil)!)
                }),
            cache: RowCache(directory: directory), userID: { "u" })
    }

    private func directory() -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("DeductionsViewModelTests-\(UUID().uuidString)", isDirectory: true)
    }

    private func model(_ data: NestData) -> DeductionsViewModel {
        DeductionsViewModel(
            data: data, reviews: ReceiptReviews(directory: directory()), now: { Date(timeIntervalSince1970: 1_800_000_000) },
            options: { FinancialYearOptions(available: [2027, 2026]) })
    }

    @Test func loadsEveryTableForTheCurrentYear() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        let content = try #require(model.state.value)
        #expect(content.financialYear == 2027)
        #expect(content.availableYears == [2027, 2026])
        #expect(content.currentMemberID == "m1")
        #expect(content.householdID == "h")
        #expect(content.rows.deductions.map(\.description) == ["Laptop"])
        let queries = server.requests.map { $0.url!.query ?? "" }
        #expect(queries.contains { $0.contains("financial_year=eq.2027") && $0.contains("order=deduction_date.asc") })
        #expect(queries.contains { $0.contains("order=name.asc") })
    }

    @Test func aFailureWithNothingCachedIsFailed() async {
        let server = Server()
        server.failing = ["deduction_group"]
        let model = model(makeData(server, directory: directory()))
        await model.load()
        guard case .failed(let error) = model.state else {
            Issue.record("not failed")
            return
        }
        #expect(error.code == .server)
    }

    @Test func aFailedRefreshKeepsTheCachedRows() async {
        let server = Server()
        let dir = directory()
        await model(makeData(server, directory: dir)).load()
        server.failing = ["deduction"]
        let again = model(makeData(server, directory: dir))
        await again.load()
        guard case .loaded(let content, _, let error) = again.state else {
            Issue.record("not loaded")
            return
        }
        #expect(content.rows.deductions.count == 1)
        #expect(error?.code == .server)
    }

    @Test func movingADeductionWritesTheWholeRowWithOnlyItsGroupChanged() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        let deduction = try #require(model.state.value?.rows.deductions.first)
        await model.move(deduction, to: "g1")
        let patch = try #require(server.requests.first { $0.httpMethod == "PATCH" })
        #expect(patch.url!.query?.contains("id=eq.d1") == true)
        let body = try #require(
            JSONSerialization.jsonObject(with: patch.httpBody!) as? [String: Any])
        #expect(body["group_id"] as? String == "g1")
        #expect(body["amount_cents"] as? Int == 60_000)
        #expect(body["full_amount_cents"] as? Int == 100_000)
        #expect(body["work_use_percent"] as? Double == 60)
        #expect(body["distance_km"] is NSNull)
        #expect(model.moveError == nil)
    }

    @Test func aFailedMoveSaysSo() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        server.failing = ["deduction"]
        let deduction = try #require(model.state.value?.rows.deductions.first)
        await model.move(deduction, to: nil)
        #expect(model.moveError == "Could not move this deduction. Please try again.")
    }

    @Test func creatingCallsTheRPCWithTheReceiptPath() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        let write = DeductionWrite(
            memberID: "m1", description: "Pens", amountCents: 500, deductionDate: "2026-08-02",
            basis: .amount, distanceKm: nil, workFromHomeHours: nil, groupID: nil,
            category: .workExpense, fullAmountCents: 500, workUsePercent: 100)
        try await model.create(DeductionSubmission(id: "new", write: write, receiptPath: "h/new/a.pdf"))
        let call = try #require(
            server.requests.first { $0.url!.path.hasSuffix("rpc/create_deduction_with_receipt") })
        let body = try #require(JSONSerialization.jsonObject(with: call.httpBody!) as? [String: Any])
        #expect(body["p_receipt_path"] as? String == "h/new/a.pdf")
        let deduction = try #require(body["p_deduction"] as? [String: Any])
        #expect(deduction["id"] as? String == "new")
        #expect(deduction["household_id"] as? String == "h")
        #expect(deduction["financial_year"] as? Int == 2027)
    }

    @Test func creatingFromATransactionSendsItsIdInTheRPC() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        let write = DeductionWrite(
            memberID: "m1", description: "Bunnings", amountCents: 4_250, deductionDate: "2026-11-20",
            basis: .amount, distanceKm: nil, workFromHomeHours: nil, groupID: nil,
            category: .workExpense, fullAmountCents: 4_250, workUsePercent: 100,
            transactionID: "t1")
        try await model.create(DeductionSubmission(id: "new", write: write, receiptPath: nil))
        let call = try #require(
            server.requests.first { $0.url!.path.hasSuffix("rpc/create_deduction_with_receipt") })
        let body = try #require(JSONSerialization.jsonObject(with: call.httpBody!) as? [String: Any])
        let deduction = try #require(body["p_deduction"] as? [String: Any])
        #expect(deduction["transaction_id"] as? String == "t1")
    }

    @Test func updatesNeverSendATransactionId() throws {
        let deduction = try JSONDecoder().decode(
            Deduction.self,
            from: Data(
                Fixtures.deduction.dropFirst().dropLast().replacingOccurrences(
                    of: "\"group_id\":null", with: "\"group_id\":null,\"transaction_id\":\"t1\"")
                    .utf8))
        #expect(deduction.transactionId == "t1")
        let body = try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(DeductionWrite(moving: deduction, to: nil))) as? [String: Any]
        #expect(body?["transaction_id"] == nil)
    }

    @Test func aDraftOpensItsFinancialYearAndKeepsTheOptions() async throws {
        let server = Server()
        let model = DeductionsViewModel(
            draft: TransactionDeductionDraft(
                transactionID: "t1", description: "Bunnings", amountCents: 4_250,
                date: "2026-03-01"),
            data: makeData(server, directory: directory()),
            reviews: ReceiptReviews(directory: directory()),
            now: { Date(timeIntervalSince1970: 1_800_000_000) },
            options: { FinancialYearOptions(available: [2027, 2026]) })
        await model.load()
        let content = try #require(model.state.value)
        #expect(content.financialYear == 2026)
        #expect(content.availableYears == [2027, 2026])
        #expect(
            server.requests.contains {
                $0.url!.path.hasSuffix("deduction") && $0.url!.query?.contains("financial_year=eq.2026") == true
            })
    }

    @Test func namesTheTransactionsDeductionsWereCreatedFrom() async throws {
        let server = Server()
        server.bodies["deduction"] = Fixtures.deduction.replacingOccurrences(
            of: "\"group_id\":null", with: "\"group_id\":null,\"transaction_id\":\"t1\"")
        server.bodies["transactions"] = "[\(ReviewFixtures.transaction("t1", description: "Bunnings"))]"
        let model = model(makeData(server, directory: directory()))
        await model.load()
        let content = try #require(model.state.value)
        #expect(content.sourceTransactions["t1"]?.description == "Bunnings")
        let read = try #require(server.requests.first { $0.url!.path.hasSuffix("transactions") })
        #expect(read.url!.query?.contains("id=in.(t1)") == true)
    }

    @Test func readsNoTransactionsWhenNoDeductionHasOne() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        #expect(model.state.value?.sourceTransactions.isEmpty == true)
        #expect(!server.requests.contains { $0.url!.path.hasSuffix("transactions") })
    }

    @Test func sharedFilesQueueAsWorkExpensesForTheSignedInMember() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        #expect(model.receiveShared([]).isEmpty)
        await model.load()
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("share-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent("file")
        try Data("pdf".utf8).write(to: file)
        let item = ShareInbox.Item(
            id: UUID().uuidString, name: "receipt.pdf", mimeType: "application/pdf", size: 3,
            createdAt: Date(), fileURL: file)
        #expect(model.receiveShared([item]) == [item.id])
        let queue = model.queue(for: "m1")
        #expect(queue.items.count == 1)
        #expect(queue.items.first?.file.name == "receipt.pdf")
        #expect(model.ledger.category(forID: queue.items[0].id) == .workExpense)
        while queue.items.first?.status == .queued || queue.items.first?.status == .reading {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(try memberRead(server) == "m1")
    }

    /// The `memberId` the last server read named.
    private func memberRead(_ server: Server) throws -> String? {
        let call = try #require(
            server.requests.last { $0.url!.path.hasSuffix("functions/v1/deduction-extract") })
        let body = try JSONSerialization.jsonObject(with: try #require(call.httpBody))
        return (body as? [String: Any])?["memberId"] as? String
    }

    @Test func aSingleReceiptsReadNamesTheFormsMemberUnlessItsGroupIsSettled() async throws {
        let server = Server()
        let model = model(makeData(server, directory: directory()))
        await model.load()
        _ = await model.attachmentHandlers(suggestingFor: "m2").read("h/r/a.pdf", .workExpense)
        #expect(try memberRead(server) == "m2")
        _ = await model.attachmentHandlers(suggestingFor: nil).read("h/r/a.pdf", .workExpense)
        #expect(try memberRead(server) == nil)
    }
}

@Suite struct ReceiptGroupTests {
    private func rows<Row: Decodable>(_ json: String) throws -> [Row] {
        try JSONDecoder().decode([Row].self, from: Data(json.utf8))
    }

    private func group(_ id: String, member: String = "m1", kind: String = "standard") throws
        -> [DeductionGroup]
    {
        try rows(
            Fixtures.group.replacingOccurrences(of: "\"g1\"", with: "\"\(id)\"")
                .replacingOccurrences(of: "\"m1\"", with: "\"\(member)\"")
                .replacingOccurrences(of: "\"standard\"", with: "\"\(kind)\""))
    }

    private func payment(_ description: String, _ date: String) throws -> [Deduction] {
        try rows(
            Fixtures.deduction.replacingOccurrences(of: "Laptop", with: description)
                .replacingOccurrences(of: "2026-08-01", with: date)
                .replacingOccurrences(of: "\"group_id\":null", with: "\"group_id\":\"g1\""))
    }

    @Test func offersTheMembersStandardGroupsWithTheirLatestDistinctPayments() throws {
        var all = DeductionsRows()
        all.groups =
            try group("g1") + group("g2") + group("g3", member: "m2")
            + group("g4", kind: "donations")
        all.deductions = try (1...7).flatMap { try payment("Shop \($0)", "2026-08-0\($0)") }
            + payment("SHOP 7", "2026-07-02")
        let candidates = ReceiptGroup.candidates(in: all, memberID: "m1")
        #expect(candidates.map(\.id) == ["g1", "g2"])
        #expect(
            candidates[0].payments.map(\.description)
                == ["Shop 7", "Shop 6", "Shop 5", "Shop 4", "Shop 3"])
        #expect(candidates[0].payments[0].date == "2026-08-07")
        #expect(candidates[1].payments.isEmpty)
        #expect(ReceiptGroup.candidates(in: all, memberID: "m3").isEmpty)
    }
}

@Suite struct DeductionsPresentationTests {
    private func deduction(_ json: String) throws -> Deduction {
        try JSONDecoder().decode(Deduction.self, from: Data(json.utf8))
    }

    private func row(basis: String, extra: String, workUse: Int = 100) throws -> Deduction {
        try deduction(
            "{\"id\":\"d\",\"household_id\":\"h\",\"member_id\":\"m\",\"financial_year\":2027,\"description\":\"x\",\"amount_cents\":1,\"full_amount_cents\":1,\"work_use_percent\":\(workUse),\"deduction_date\":\"2026-09-01\",\"basis\":\"\(basis)\",\"category\":\"work_expense\",\(extra),\"group_id\":null,\"created_at\":\"2026-01-01T00:00:00Z\",\"updated_at\":\"2026-01-01T00:00:00Z\"}"
        )
    }

    @Test func labelsTheDateWithDistanceHoursOrWorkUse() throws {
        let plain = try row(basis: "amount", extra: "\"distance_km\":null,\"work_from_home_hours\":null")
        #expect(DeductionsPresentation.dateLabel(plain).hasPrefix("1 Sep"))
        let distance = try row(basis: "distance", extra: "\"distance_km\":120,\"work_from_home_hours\":null")
        #expect(DeductionsPresentation.dateLabel(distance).hasSuffix("2026 · 120km"))
        let hours = try row(basis: "hours", extra: "\"distance_km\":null,\"work_from_home_hours\":12.5")
        #expect(DeductionsPresentation.dateLabel(hours).hasSuffix("2026 · 12.5 hours"))
        let part = try row(
            basis: "amount", extra: "\"distance_km\":null,\"work_from_home_hours\":null", workUse: 60)
        #expect(DeductionsPresentation.dateLabel(part).hasSuffix("2026 · 60% work use"))
    }
}

@Suite struct TransactionDeductionDraftTests {
    private var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    private func transaction(_ description: String, postedAt: String = "2026-11-20T02:30:00+00:00")
        throws -> LedgerTransaction
    {
        let json = ReviewFixtures.transaction("t1", description: description)
            .replacingOccurrences(of: "2026-11-20T02:30:00+00:00", with: postedAt)
        return try JSONDecoder().decode(LedgerTransaction.self, from: Data(json.utf8))
    }

    @Test func takesTheOutflowsWordsPositiveAmountAndDate() throws {
        let draft = TransactionDeductionDraft(transaction: try transaction("Bunnings"), date: "2026-11-20")
        #expect(draft.transactionID == "t1")
        #expect(draft.description == "Bunnings")
        #expect(draft.amountCents == 4_250)
        #expect(draft.date == "2026-11-20")
        #expect(draft.financialYear == 2027)
    }

    @Test func anUnnamedTransactionIsACardPurchase() throws {
        #expect(
            TransactionDeductionDraft(transaction: try transaction(""), date: "2026-11-20").description
                == "Card purchase")
    }

    @Test func theFinancialYearTurnsOverOnTheFirstOfJuly() {
        #expect(DeductionsPresentation.financialYear(ofISODate: "2027-06-30") == 2027)
        #expect(DeductionsPresentation.financialYear(ofISODate: "2027-07-01") == 2028)
    }

    @Test func labelsTheSourceTransaction() throws {
        #expect(
            DeductionsPresentation.sourceLabel(try transaction("Bunnings"), calendar: utc)
                == "From Bunnings · 20 Nov 2026")
    }
}

@MainActor
@Suite struct DeductionFormStateTests {
    @Test func aTransactionFillsTheFormAndAReadNeverOverwritesIt() throws {
        let draft = TransactionDeductionDraft(
            transactionID: "t1", description: "Bunnings", amountCents: 4_250, date: "2026-11-20")
        let state = DeductionFormState(
            memberID: "m1", financialYear: 2027, transaction: draft, today: "2026-12-01")
        #expect(state.description == "Bunnings")
        #expect(state.amount == "42.5")
        #expect(state.date == "2026-11-20")
        #expect(state.category == .workExpense)
        #expect(
            !state.prefill(
                DeductionExtraction(description: "Read", deductionDate: "2026-07-04", amountCents: 1)))
        #expect(state.description == "Bunnings")
        #expect(state.write().transactionID == "t1")
    }

    @Test func aFormWithNoTransactionWritesNone() {
        #expect(
            DeductionFormState(memberID: "m1", financialYear: 2027, today: "2026-08-01")
                .write().transactionID == nil)
    }

    private func form(initial: Deduction? = nil, extraction: DeductionExtraction? = nil)
        -> DeductionFormState
    {
        DeductionFormState(
            memberID: "m1", financialYear: 2027, initial: initial, extraction: extraction,
            today: "2026-08-01")
    }

    @Test func aReadFillsOnlyWhatTheMemberHasLeftAlone() {
        let state = form()
        state.setDescription("Typed")
        let filled = state.prefill(
            DeductionExtraction(description: "Read", deductionDate: "2026-07-04", amountCents: 1_250))
        #expect(filled)
        #expect(state.description == "Typed")
        #expect(state.amount == "12.5")
        #expect(state.date == "2026-07-04")
        #expect(!state.prefill(DeductionExtraction()))
    }

    private func group(_ id: String, kind: String = "standard") throws -> DeductionGroup {
        try JSONDecoder().decode(
            DeductionGroup.self,
            from: Data(
                Fixtures.group.dropFirst().dropLast()
                    .replacingOccurrences(of: "\"g1\"", with: "\"\(id)\"")
                    .replacingOccurrences(of: "\"standard\"", with: "\"\(kind)\"").utf8))
    }

    private func groupedForm(
        openedFrom: DeductionGroup? = nil, category: DeductionCategory? = nil,
        extraction: DeductionExtraction? = nil, transaction: TransactionDeductionDraft? = nil
    ) throws -> DeductionFormState {
        DeductionFormState(
            memberID: "m1", financialYear: 2027, openedFrom: openedFrom,
            groups: [try group("g1"), try group("g2"), try group("gd", kind: "donations")],
            category: category, extraction: extraction, transaction: transaction,
            today: "2026-08-01")
    }

    @Test func aReadPreselectsAnOfferedGroupWithoutCountingAsAFilledField() throws {
        let state = try groupedForm()
        #expect(!state.prefill(DeductionExtraction(groupID: "g1")))
        #expect(state.pickedGroupID == "g1")
        #expect(state.groupSuggested)
        #expect(state.write().groupID == "g1")
        #expect(DeductionExtraction(groupID: "g1").isEmpty)
    }

    @Test func aGroupTheFormDoesNotOfferIsIgnored() throws {
        for id in ["elsewhere", "gd"] {
            let state = try groupedForm()
            state.prefill(DeductionExtraction(groupID: id))
            #expect(state.pickedGroupID == nil)
            #expect(try groupedForm(extraction: DeductionExtraction(groupID: id)).pickedGroupID == nil)
        }
    }

    @Test func aReadNeverReplacesTheGroupTheMemberPickedNoneIncluded() throws {
        for picked in ["g2", nil] {
            let state = try groupedForm()
            state.setGroup(picked)
            state.prefill(DeductionExtraction(groupID: "g1"))
            #expect(state.pickedGroupID == picked)
            #expect(!state.groupSuggested)
        }
    }

    @Test func aReplacementReceiptClearsOnlyASuggestedGroup() throws {
        let state = try groupedForm()
        state.prefill(DeductionExtraction(groupID: "g1"))
        state.prefill(DeductionExtraction(description: "Read"))
        #expect(state.pickedGroupID == nil)
        state.prefill(DeductionExtraction(groupID: "g1"))
        state.setGroup("g1")
        state.prefill(DeductionExtraction(description: "Read"))
        #expect(state.pickedGroupID == "g1")
    }

    @Test func aQueuedDraftOpensOnItsSuggestedGroup() throws {
        let extraction = DeductionExtraction(description: "Pens", groupID: "g2")
        #expect(try groupedForm(extraction: extraction).pickedGroupID == "g2")
        let donation = try groupedForm(category: .donation, extraction: extraction)
        #expect(donation.pickedGroupID == nil)
    }

    @Test func aDraftsOwnGroupIsNotReplacedByItsSuggestion() throws {
        let state = DeductionFormState(
            memberID: "m1", financialYear: 2027, groups: [try group("g1"), try group("g2")],
            extraction: DeductionExtraction(groupID: "g2"), groupID: "g1", today: "2026-08-01")
        #expect(state.pickedGroupID == "g1")
        #expect(!state.groupSuggested)
    }

    @Test func aFormOpenedFromAGroupKeepsIt() throws {
        let state = try groupedForm(openedFrom: try group("g2"))
        state.prefill(DeductionExtraction(groupID: "g1"))
        #expect(state.pickedGroupID == "g2")
        #expect(!state.groupSuggested)
        #expect(state.write().groupID == "g2")
    }

    @Test func aDonationTakesNoSuggestion() throws {
        let state = try groupedForm(category: .donation)
        state.prefill(DeductionExtraction(groupID: "g1"))
        #expect(state.pickedGroupID == nil)
        #expect(state.write().groupID == nil)
    }

    @Test func aFormFromATransactionTakesTheSuggestion() throws {
        let state = try groupedForm(
            transaction: TransactionDeductionDraft(
                transactionID: "t1", description: "Bunnings", amountCents: 4_250, date: "2026-11-20"))
        #expect(!state.prefill(DeductionExtraction(description: "Read", groupID: "g1")))
        #expect(state.description == "Bunnings")
        #expect(state.pickedGroupID == "g1")
    }

    @Test func theReadNoteOwnsUpToASuggestedGroup() {
        #expect(ReadNote.text(filledNothing: true, groupSuggested: true).hasPrefix("The group below"))
        #expect(ReadNote.text(filledNothing: false, groupSuggested: true).contains("suggested the group"))
        #expect(!ReadNote.text(filledNothing: false, groupSuggested: false).contains("group"))
    }

    @Test func aDollarWorkExpenseApportionsByWorkUse() {
        let state = form()
        state.setAmount("1000")
        state.workUse = "60"
        state.figures = DeductionFigures(
            centsPerKm: 91, maxClaimableKm: 5000, centsPerHour: 70, distanceCents: 0, hoursCents: 0,
            apportionedCents: 60_000)
        let write = state.write()
        #expect(write.amountCents == 60_000)
        #expect(write.fullAmountCents == 100_000)
        #expect(write.workUsePercent == 60)
        #expect(state.canSubmit(receiptBusy: false) == false)
        state.setDescription("Laptop")
        #expect(state.canSubmit(receiptBusy: false))
        #expect(!state.canSubmit(receiptBusy: true))
    }

    @Test func aDonationAndATaxAgentFeeAreClaimedInFullOnTheDollarBasis() {
        let state = form()
        state.chosenBasis = .distance
        state.workUse = "50"
        state.category = .donation
        state.setAmount("50")
        let write = state.write()
        #expect(write.basis == .amount)
        #expect(write.workUsePercent == 100)
        #expect(write.groupID == nil)
        #expect(write.distanceKm == nil)
    }

    @Test func theDistanceBasisClaimsTheEnginesFigureAndWarnsOverTheCap() {
        let state = form()
        state.chosenBasis = .distance
        state.distance = "6000"
        state.figures = DeductionFigures(
            centsPerKm: 91, maxClaimableKm: 5000, centsPerHour: 70, distanceCents: 546_000,
            hoursCents: 0, apportionedCents: 0)
        #expect(state.overCap)
        let write = state.write()
        #expect(write.amountCents == 546_000)
        #expect(write.distanceKm == 6000)
        #expect(write.fullAmountCents == 546_000)
        #expect(state.figuresInput.distanceKm == 6000)
    }

    @Test func editingReopensOnTheFullCostAndKeepsItsBasis() throws {
        let initial = try JSONDecoder().decode(
            Deduction.self,
            from: Data(
                "{\"id\":\"d\",\"household_id\":\"h\",\"member_id\":\"m1\",\"financial_year\":2027,\"description\":\"Laptop\",\"amount_cents\":60000,\"full_amount_cents\":100000,\"work_use_percent\":60,\"deduction_date\":\"2026-08-01\",\"basis\":\"hours\",\"category\":\"work_expense\",\"distance_km\":null,\"work_from_home_hours\":10,\"group_id\":null,\"created_at\":\"2026-01-01T00:00:00Z\",\"updated_at\":\"2026-01-01T00:00:00Z\"}"
                    .utf8))
        let state = form(initial: initial)
        #expect(state.amount == "1000")
        #expect(state.basis == .hours)
        #expect(state.hours == "10")
        #expect(state.workUse == "60")
    }
}

@Suite struct DeductionExtractionTests {
    @Test func readsTheFieldsAReplyCarries() throws {
        let body = Data(
            #"{"model":"m","fields":{"description":"Pens","deduction_date":"2026-08-01","amount_cents":1250}}"#.utf8)
        #expect(
            DeductionExtractor.read(body)
                == DeductionExtraction(
                    description: "Pens", deductionDate: "2026-08-01", amountCents: 1_250))
        #expect(
            DeductionExtractor.read(Data(#"{"model":"m","fields":{"group_id":"g1"}}"#.utf8))
                == DeductionExtraction(groupID: "g1"))
        #expect(DeductionExtractor.read(Data(#"{"fields":{}}"#.utf8)) == nil)
        #expect(DeductionExtractor.read(Data(#"{"model":"m","fields":{"amount_cents":-1}}"#.utf8))?.isEmpty == true)
    }

    @Test func readsFailuresIntoTheirOwnStates() {
        func outcome(_ json: String) -> DeductionExtractionOutcome {
            DeductionExtractor.readFailure(Data(json.utf8))
        }
        #expect(outcome(#"{"code":"unsupported_type"}"#) == .unsupported(DeductionExtractor.unsupportedMessage))
        #expect(outcome(#"{"configured":false}"#) == .notConfigured(DeductionExtractor.unconfiguredMessage))
        #expect(outcome(#"{"outOfCredit":true,"error":"Top up"}"#) == .outOfCredit("Top up"))
        #expect(outcome(#"{"keyRejected":true}"#) == .keyRejected(DeductionExtractor.keyRejectedMessage))
        #expect(
            outcome(#"{"notReceipt":true,"reason":"A menu."}"#)
                == .notReceipt(message: DeductionExtractor.notReceiptMessage, reason: "A menu."))
        #expect(outcome(#"{"error":"Could not resolve household"}"#) == .failed(DeductionExtractor.failedMessage))
        #expect(DeductionExtractor.readFailure(nil) == .failed(DeductionExtractor.failedMessage))
    }

    @Test func readingThatIsOffHaltsTheQueue() {
        guard case .halt = DeductionExtractor.readResult(.outOfCredit("x")) else {
            Issue.record("not halted")
            return
        }
        guard case .failed(let message) = DeductionExtractor.readResult(
            .notReceipt(message: "No.", reason: "A menu."))
        else {
            Issue.record("not failed")
            return
        }
        #expect(message == "No. A menu.")
    }
}

@Suite struct DeductionReceiptFileTests {
    @Test func aDownloadNameDropsTheGeneratedPrefix() {
        #expect(
            DeductionsService.downloadName("h/d/0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f-scan.heic")
                == "scan.heic")
    }
}
