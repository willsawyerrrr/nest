import Foundation
import Testing

@testable import Nest

/// Unsaved deduction receipts outlive the screen and the app.
@MainActor
@Suite struct ReceiptReviewsTests {
    nonisolated private static let stamp =
        "\"created_at\":\"2026-01-01T00:00:00Z\",\"updated_at\":\"2026-01-01T00:00:00Z\""

    /// Answers the screen's reads, records uploads and deletions, and reads receipts.
    private final class Server: @unchecked Sendable {
        private let lock = NSLock()
        private var recorded: [URLRequest] = []
        private var holding = false
        private var holdingUploads = false
        private var receipts: (body: String, status: Int) = ("[]", 200)
        var reads: Int { count { $0.url!.path.hasSuffix("deduction-extract") } }
        var uploads: Int { count { $0.httpMethod == "POST" && $0.url!.path.contains("/object/receipts/") } }
        var deletions: Int { count { $0.httpMethod == "DELETE" } }
        /// While on, a read never answers.
        var holdsReads: Bool {
            get { lock.withLock { holding } }
            set { lock.withLock { holding = newValue } }
        }
        var lookups: Int { count { $0.httpMethod == "GET" && $0.url!.query?.contains("storage_path=eq.") == true } }
        /// What a look-up of the deductions holding a stored file answers.
        func answerLookups(_ body: String, status: Int = 200) { lock.withLock { receipts = (body, status) } }
        /// While on, an upload never answers.
        var holdsUploads: Bool {
            get { lock.withLock { holdingUploads } }
            set { lock.withLock { holdingUploads = newValue } }
        }
        private func count(_ matches: (URLRequest) -> Bool) -> Int {
            lock.withLock { recorded.filter(matches).count }
        }

        func reply(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
            lock.withLock { recorded.append(request) }
            let name = request.url!.lastPathComponent
            while holdsUploads && request.url!.path.contains("/object/receipts/") {
                try await Task.sleep(for: .milliseconds(10))
            }
            var body = "[]"
            var status = 200
            if name == "members" {
                body =
                    "[{\"id\":\"m1\",\"household_id\":\"h\",\"user_id\":\"u\",\"name\":\"Will\",\"email\":null,\"date_of_birth\":null,\"up_connected_at\":null,\"up_sync_failed_at\":null,\(ReceiptReviewsTests.stamp)}]"
            } else if name == "deduction-extract" {
                while holdsReads { try await Task.sleep(for: .milliseconds(10)) }
                body = #"{"model":"m","fields":{"description":"Pens","amount_cents":1250}}"#
            }
            if request.url!.query?.contains("storage_path=eq.") == true {
                (body, status) = lock.withLock { receipts }
            }
            return (
                Data(body.utf8),
                HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
            )
        }
    }

    private let root = FileManager.default.temporaryDirectory
        .appendingPathComponent("ReceiptReviewsTests-\(UUID().uuidString)", isDirectory: true)
    private let server = Server()

    private var store: URL { root.appendingPathComponent("store", isDirectory: true) }

    private func model(_ reviews: ReceiptReviews, user: String = "u") async -> DeductionsViewModel {
        let server = server
        let model = DeductionsViewModel(
            data: NestData(
                api: SupabaseAPI(
                    baseURL: URL(string: "https://example.supabase.co")!, anonKey: "a",
                    accessToken: { "t" }, send: { try await server.reply($0) }),
                cache: RowCache(directory: root.appendingPathComponent("rows", isDirectory: true)),
                userID: { user }),
            reviews: reviews, now: { Date(timeIntervalSince1970: 1_800_000_000) },
            options: { FinancialYearOptions(available: [2027, 2026]) })
        await model.load()
        return model
    }

    private func file(_ name: String = "receipt.pdf") throws -> UploadRules.PickedFile {
        let folder = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent(name)
        try Data("pdf".utf8).write(to: url)
        return UploadRules.PickedFile(name: name, url: url)
    }

    private func shared(_ count: Int) throws -> [ShareInbox.Item] {
        try (0..<count).map { index in
            ShareInbox.Item(
                id: UUID().uuidString, name: "\(index).pdf", mimeType: "application/pdf", size: 3,
                createdAt: Date(), fileURL: try file("\(index).pdf").url)
        }
    }

    private func wait(_ done: () -> Bool) async {
        for _ in 0..<500 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
        #expect(done())
    }

    private func files(under directory: URL) -> [String] {
        (FileManager.default.enumerator(at: directory, includingPropertiesForKeys: nil)?.allObjects ?? [])
            .compactMap { ($0 as? URL)?.lastPathComponent }
    }

    @Test func closingTheScreenKeepsADraftForTheNextOne() async throws {
        let reviews = ReceiptReviews(directory: store)
        let sheet = await model(reviews)
        let items = try shared(1)
        #expect(sheet.receiveShared(items) == items.map(\.id))
        sheet.close()
        let queue = await model(reviews).queue(for: "m1")
        await wait { queue.items.first?.status == .ready }
        #expect(queue.items.first?.value?.extraction?.description == "Pens")
        #expect(server.deletions == 0)
    }

    @Test func closingTheScreenDropsSavedRows() async throws {
        let model = await model(ReceiptReviews(directory: store))
        model.addReceipts([try file()], memberID: "m1", category: .workExpense)
        let queue = model.queue(for: "m1")
        await wait { queue.items.first?.status == .ready }
        queue.finish(queue.items[0].id, saved: true)
        model.close()
        #expect(queue.items.isEmpty)
        #expect(server.deletions == 0)
        #expect(await self.model(ReceiptReviews(directory: store)).queue(for: "m1").items.isEmpty)
    }

    @Test func aDraftIsRestoredWithoutStoringOrReadingItAgain() async throws {
        let first = await model(ReceiptReviews(directory: store))
        first.addReceipts([try file()], memberID: "m1", category: .donation)
        let before = first.queue(for: "m1")
        await wait { before.items.first?.status == .ready }

        let second = await model(ReceiptReviews(directory: store))
        let item = try #require(second.queue(for: "m1").items.first)
        #expect(item.id == before.items[0].id)
        #expect(item.path == before.items[0].path)
        #expect(item.status == .ready)
        #expect(item.value == before.items[0].value)
        #expect(second.ledger.category(forID: item.id) == .donation)
        #expect(server.uploads == 1)
        #expect(server.reads == 1)
    }

    @Test func anInterruptedReadStartsAgainWithoutStoringTheFileTwice() async throws {
        server.holdsReads = true
        let first = await model(ReceiptReviews(directory: store))
        first.addReceipts([try file()], memberID: "m1", category: .workExpense)
        await wait { server.reads == 1 }

        let queue = await model(ReceiptReviews(directory: store)).queue(for: "m1")
        await wait { server.reads == 2 }
        server.holdsReads = false
        await wait { queue.items.first?.status == .ready }
        #expect(server.uploads == 1)
    }

    @Test func aFileNotYetStoredIsKeptOnDeviceUntilItIs() throws {
        let ledger = DeductionCategoryLedger()
        let storage = ReceiptReviewStorage(directory: store)
        let picked = try file()
        let id = ledger.mint()
        var item = QueueItem<DeductionDraft>(id: id, file: picked)
        storage.save([item], ledger: ledger)
        try FileManager.default.removeItem(at: picked.url)

        let restored = try #require(ReceiptReviewStorage(directory: store).load().first)
        #expect(restored.path == nil)
        let copy = storage.fileURL(id: id, name: "receipt.pdf")
        #expect(try Data(contentsOf: copy) == Data("pdf".utf8))

        item.path = "h/\(id)/receipt.pdf"
        storage.save([item], ledger: ledger)
        #expect(!FileManager.default.fileExists(atPath: copy.path))
    }

    @Test func discardingDeletesTheStoredFileAndTheDraft() async throws {
        let model = await model(ReceiptReviews(directory: store))
        model.addReceipts([try file()], memberID: "m1", category: .workExpense)
        let queue = model.queue(for: "m1")
        await wait { queue.items.first?.status == .ready }
        queue.finish(queue.items[0].id, saved: false)
        await wait { server.deletions == 1 }
        #expect(await self.model(ReceiptReviews(directory: store)).queue(for: "m1").items.isEmpty)
        #expect(!files(under: store).contains("receipt.pdf"))
    }

    @Test(arguments: [true, false])
    func discardingLeavesAFileADeductionHoldsOrMight(lookupSucceeds: Bool) async throws {
        let model = await model(ReceiptReviews(directory: store))
        model.addReceipts([try file()], memberID: "m1", category: .workExpense)
        let queue = model.queue(for: "m1")
        await wait { queue.items.first?.status == .ready }
        server.answerLookups(
            lookupSucceeds
                ? "[{\"id\":\"r\",\"household_id\":\"h\",\"deduction_id\":\"d\",\"storage_path\":\"p\",\"created_at\":\"2026-01-01T00:00:00Z\"}]"
                : "{}",
            status: lookupSucceeds ? 200 : 500)
        queue.finish(queue.items[0].id, saved: false)
        #expect(queue.items.isEmpty)
        await wait { server.lookups > 0 }
        try await Task.sleep(for: .milliseconds(200))
        #expect(server.deletions == 0)
    }

    @Test func sharedFilesOverTheLimitStayInTheInbox() async throws {
        let model = await model(ReceiptReviews(directory: store))
        let items = try shared(BulkUpload.maxBatchFiles + 2)
        #expect(model.receiveShared(items) == items.prefix(BulkUpload.maxBatchFiles).map(\.id))
        #expect(model.queue(for: "m1").skipped == 2)
        #expect(model.receiveShared(Array(items.suffix(2))).isEmpty)
    }

    @Test func aSharedFileThatCannotBeKeptStaysInTheInbox() async throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try Data().write(to: store)
        let model = await model(ReceiptReviews(directory: store))
        #expect(model.receiveShared(try shared(1)).isEmpty)
        #expect(model.queue(for: "m1").items.isEmpty)
    }

    @Test func anotherUserSeesNoneOfThem() async throws {
        let reviews = ReceiptReviews(directory: store)
        let mine = await model(reviews)
        mine.addReceipts([try file()], memberID: "m1", category: .workExpense)
        #expect(await model(reviews, user: "other").queue(for: "m1").items.isEmpty)
        #expect(await model(ReceiptReviews(directory: store), user: "other").queue(for: "m1").items.isEmpty)
        #expect(mine.queue(for: "m1").items.count == 1)
    }

    @Test func anUnreadableListIsSetAsideWithItsFiles() async throws {
        let member = store.appendingPathComponent("u/m1", isDirectory: true)
        let folder = member.appendingPathComponent("files/x", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data("pdf".utf8).write(to: folder.appendingPathComponent("lost.pdf"))
        try Data("{not json".utf8).write(to: member.appendingPathComponent("items.json"))
        let model = await model(ReceiptReviews(directory: store))
        #expect(model.queue(for: "m1").items.isEmpty)
        model.addReceipts([try file()], memberID: "m1", category: .workExpense)
        let names = files(under: member)
        #expect(names.contains("lost.pdf"))
        #expect(names.contains { $0.hasSuffix(".unreadable.json") })
    }

    @Test func changingTheYearKeepsTheDrafts() async throws {
        let model = await model(ReceiptReviews(directory: store))
        model.addReceipts([try file()], memberID: "m1", category: .workExpense)
        model.selectFinancialYear(2026)
        await model.load()
        #expect(model.queue(for: "m1").items.count == 1)
    }

    // MARK: A receipt on an add form

    private func attachment(_ model: DeductionsViewModel) -> ReceiptAttachment {
        ReceiptAttachment(
            handlers: model.attachmentHandlers(suggestingFor: "m1"), onLeave: { model.adopt($0, memberID: "m1") })
    }

    private func add(_ attachment: ReceiptAttachment) async throws {
        await attachment.add(try file(), category: { .workExpense }, onExtracted: { _ in true })
    }

    @Test func leavingAReadReceiptMakesItADraft() async throws {
        let model = await model(ReceiptReviews(directory: store))
        let attachment = attachment(model)
        let id = attachment.deductionID
        try await add(attachment)
        let path = attachment.path
        attachment.leave(category: .taxAgentFees, groupID: "g1")
        let item = try #require(model.queue(for: "m1").items.first)
        #expect(item.id == id)
        #expect(item.path == path)
        #expect(item.status == .ready)
        #expect(item.value?.extraction?.amountCents == 1_250)
        #expect(attachment.path == nil)
        #expect(attachment.deductionID != id)
        #expect(server.deletions == 0)
        let restored = await self.model(ReceiptReviews(directory: store))
        #expect(restored.queue(for: "m1").items.map(\.id) == [id])
        #expect(restored.ledger.category(forID: id) == .taxAgentFees)
        #expect(restored.ledger.groupID(forID: id) == "g1")
    }

    @Test func aSuggestedGroupIsRestoredWithItsDraft() async throws {
        let model = await model(ReceiptReviews(directory: store))
        model.adopt(
            LeftReceipt(
                id: UUID().uuidString.lowercased(), file: try file(), path: "h/r/a.pdf",
                readable: true, category: .workExpense, groupID: nil,
                outcome: .read(DeductionExtraction(description: "Pens", groupID: "g1"))),
            memberID: "m1")
        let restored = await self.model(ReceiptReviews(directory: store)).queue(for: "m1")
        #expect(restored.items.first?.value?.extraction?.groupID == "g1")
    }

    @Test func leavingMidReadLetsTheQueueReadIt() async throws {
        server.holdsReads = true
        let model = await model(ReceiptReviews(directory: store))
        let attachment = attachment(model)
        let adding = Task { try await add(attachment) }
        await wait { attachment.state == .reading }
        attachment.leave(category: .workExpense, groupID: nil)
        server.holdsReads = false
        try await adding.value
        let queue = model.queue(for: "m1")
        await wait { queue.items.first?.status == .ready }
        #expect(server.uploads == 1)
        #expect(server.deletions == 0)
    }

    @Test func leavingMidUploadLetsTheQueueStoreIt() async throws {
        server.holdsUploads = true
        let model = await model(ReceiptReviews(directory: store))
        let attachment = attachment(model)
        let adding = Task { try await add(attachment) }
        await wait { server.uploads == 1 }
        attachment.leave(category: .workExpense, groupID: nil)
        server.holdsUploads = false
        try await adding.value
        let queue = model.queue(for: "m1")
        await wait { queue.items.first?.status == .ready }
        #expect(queue.items.count == 1)
        // The form's own copy goes; the queue's stays.
        #expect(server.uploads == 2)
        await wait { server.deletions == 1 }
    }

    @Test func cancellingDeletesTheReceipt() async throws {
        let model = await model(ReceiptReviews(directory: store))
        let attachment = attachment(model)
        try await add(attachment)
        attachment.abandon()
        attachment.leave(category: .workExpense, groupID: nil)
        await wait { server.deletions == 1 }
        #expect(model.queue(for: "m1").items.isEmpty)
    }

    @Test func anAddFormLeavesAFileADeductionHolds() async throws {
        let model = await model(ReceiptReviews(directory: store))
        server.answerLookups(
            "[{\"id\":\"r\",\"household_id\":\"h\",\"deduction_id\":\"d\",\"storage_path\":\"p\",\"created_at\":\"2026-01-01T00:00:00Z\"}]")
        let attachment = attachment(model)
        try await add(attachment)
        try await add(attachment)
        await wait { server.lookups == 1 }
        await attachment.remove()
        #expect(server.lookups == 2)
        try await add(attachment)
        attachment.abandon()
        await wait { server.lookups == 3 }
        try await Task.sleep(for: .milliseconds(200))
        #expect(attachment.path == nil)
        #expect(server.deletions == 0)
    }

    @Test func leavingDuringASaveMakesADraftOnlyIfItFails() async throws {
        let model = await model(ReceiptReviews(directory: store))
        let saved = attachment(model)
        try await add(saved)
        saved.beginSave()
        saved.leave(category: .workExpense, groupID: nil)
        saved.keep()
        #expect(model.queue(for: "m1").items.isEmpty)

        let failed = attachment(model)
        try await add(failed)
        failed.beginSave()
        failed.leave(category: .workExpense, groupID: nil)
        #expect(model.queue(for: "m1").items.isEmpty)
        failed.saveFailed()
        #expect(model.queue(for: "m1").items.count == 1)
        #expect(server.deletions == 0)
    }

    @Test func cancellingDuringASaveDeletesTheReceiptOnlyIfItFails() async throws {
        let model = await model(ReceiptReviews(directory: store))
        for fails in [false, true] {
            let attachment = attachment(model)
            try await add(attachment)
            attachment.beginSave()
            attachment.abandon()
            attachment.leave(category: .workExpense, groupID: nil)
            if fails { attachment.saveFailed() } else { attachment.keep() }
        }
        await wait { server.deletions == 1 }
        #expect(model.queue(for: "m1").items.isEmpty)
    }
}
