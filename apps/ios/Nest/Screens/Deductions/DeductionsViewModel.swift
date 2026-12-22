import Foundation
import Observation

/// What the Deductions screen renders once loaded.
struct DeductionsContent: Equatable, Sendable {
    let rows: DeductionsRows
    let financialYear: Int
    let availableYears: [Int]
    /// The `members` row whose `user_id` is the session user.
    let currentMemberID: String?
    let householdID: String?
    /// The ledger transactions the shown deductions were created from, by id; a
    /// transaction the member cannot see is absent.
    var sourceTransactions: [String: LedgerTransaction] = [:]
    /// In the household's timezone, whose local day dates each source transaction.
    var calendar: Calendar = .current
}

/// Mints queue ids and remembers the category each file was added as, so a read is
/// primed for the kind of document chosen when the file was picked. A stored file's
/// path is `<household>/<id>/<uuid>-<name>`, so the id in it finds the category.
final class DeductionCategoryLedger: @unchecked Sendable {
    private let lock = NSLock()
    private var pending: DeductionCategory = .workExpense
    private var byID: [String: DeductionCategory] = [:]
    private var groups: [String: String] = [:]

    /// Sets the category the next minted ids are recorded under.
    func expect(_ category: DeductionCategory) { lock.withLock { pending = category } }

    func mint() -> String {
        let id = UUID().uuidString.lowercased()
        lock.withLock { byID[id] = pending }
        return id
    }

    /// Records an id minted elsewhere, with the group it was being added to.
    func record(_ id: String, category: DeductionCategory, groupID: String?) {
        lock.withLock {
            byID[id] = category
            groups[id] = groupID
        }
    }

    func groupID(forID id: String) -> String? { lock.withLock { groups[id] } }

    func category(forID id: String) -> DeductionCategory {
        lock.withLock { byID[id] } ?? .workExpense
    }

    func category(forPath path: String) -> DeductionCategory {
        let parts = path.split(separator: "/")
        return parts.count > 1 ? category(forID: String(parts[1])) : .workExpense
    }
}

/// Where the queue's handlers find the household, year and groups they work in.
final class DeductionsContext: @unchecked Sendable {
    private let lock = NSLock()
    private var household: String?
    private var year = 0
    private var rows = DeductionsRows()

    func set(household: String?, financialYear: Int, rows: DeductionsRows) {
        lock.withLock {
            self.household = household ?? self.household
            year = financialYear
            self.rows = rows
        }
    }

    /// The groups a receipt added for `memberID` may belong to; none without a member.
    func groups(for memberID: String?) -> [ReceiptGroup] {
        guard let memberID else { return [] }
        return ReceiptGroup.candidates(in: lock.withLock { rows }, memberID: memberID)
    }

    var snapshot: (household: String?, financialYear: Int) { lock.withLock { (household, year) } }
}

/// Loads the household's deductions, groups and receipts for a financial year through
/// the cache, and performs every write the screen makes. Each member's receipt queue
/// (one per member, as on the web) comes from `ReceiptReviews`, which outlives the screen.
@MainActor @Observable
final class DeductionsViewModel {
    private(set) var state: ScreenState<DeductionsContent> = .loading
    /// The year shown: the household's current one until another is selected; nil
    /// until the first load picks it.
    private(set) var financialYear: Int?
    /// A write failure the screen shows beneath the list it came from.
    var moveError: String?

    let service: DeductionsService
    private let store: ReceiptReviews
    /// The signed-in user, known once the screen has loaded.
    private var userID = ""
    private var reviews: ReceiptReviews.User { store.user(userID) }
    var ledger: DeductionCategoryLedger { reviews.ledger }
    private var context: DeductionsContext { reviews.context }
    private let data: NestData
    private let now: @Sendable () -> Date
    private let options: @Sendable () async throws -> FinancialYearOptions
    private var available: [Int] = []
    /// The transaction the add form opens prefilled from, for the signed-in member.
    let draft: TransactionDeductionDraft?
    private var sources: (ids: Set<String>, rows: [String: LedgerTransaction]) = ([], [:])

    init(
        draft: TransactionDeductionDraft? = nil,
        data: NestData = .live, reviews: ReceiptReviews = .shared,
        now: @escaping @Sendable () -> Date = { Date() },
        options: @escaping @Sendable () async throws -> FinancialYearOptions =
            ScreenEngine.financialYearOptions
    ) {
        self.draft = draft
        financialYear = draft?.financialYear
        self.data = data
        store = reviews
        self.now = now
        self.options = options
        service = DeductionsService(data: data)
    }

    /// Streams the screen's rows for the chosen year until the fresh fetch lands. Call
    /// from `.task(id: financialYear)`; `selectFinancialYear` changes the id.
    func load() async {
        do {
            if available.isEmpty {
                let resolved = try await options()
                available = resolved.available
                if financialYear == nil { financialYear = await data.financialYear(containing: now()) }
            }
        } catch {
            state = .failed(NestError(.unknown))
            return
        }
        guard let year = financialYear else { return }
        let calendar = await data.householdCalendar(.current)
        let stream = RowsCombiner.stream(
            initial: DeductionsRows(), sources: DeductionsRows.sources(financialYear: year),
            data: data)
        do {
            let userID = try await data.userID()
            self.userID = userID
            for try await snapshot in stream {
                let household = snapshot.rows.members.first?.householdId
                context.set(household: household, financialYear: year, rows: snapshot.rows)
                let sourceRows = await sourceTransactions(for: snapshot.rows.deductions)
                state = .loaded(
                    DeductionsContent(
                        rows: snapshot.rows, financialYear: year, availableYears: available,
                        currentMemberID: snapshot.rows.members.first { $0.userId == userID }?.id,
                        householdID: household, sourceTransactions: sourceRows,
                        calendar: calendar),
                    isRefreshing: snapshot.isCached, refreshError: nil)
            }
        } catch is CancellationError {
            return
        } catch {
            let failure = (NestError.from(error) as? NestError) ?? NestError(.unknown)
            if let content = state.value {
                state = .loaded(content, isRefreshing: false, refreshError: failure)
            } else {
                state = .failed(failure)
            }
        }
    }

    /// The transactions `deductions` were created from, read again only when the set
    /// of them changes. A failed read leaves them unnamed rather than failing the screen.
    private func sourceTransactions(for deductions: [Deduction]) async -> [String: LedgerTransaction] {
        let ids = Set(deductions.compactMap(\.transactionId))
        if ids == sources.ids { return sources.rows }
        var found: [LedgerTransaction] = []
        if !ids.isEmpty {
            let stream = data.rows(
                LedgerTransaction.self, filters: [.in("id", ids.sorted())], cached: false)
            do { for try await snapshot in stream { found = snapshot.rows } } catch { return [:] }
        }
        sources = (ids, Dictionary(found.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first }))
        return sources.rows
    }

    /// Discards the shown state and loads again.
    func retry() async {
        if state.value == nil { state = .loading }
        await load()
    }

    func selectFinancialYear(_ year: Int) {
        guard year != financialYear else { return }
        financialYear = year
    }

    // MARK: Writes

    private var householdID: String? { state.value?.householdID }

    private enum WriteError: Error { case notLoaded }

    private func run(_ operation: () async throws -> Void) async throws {
        do {
            try await operation()
        } catch {
            await load()
            throw error
        }
        await load()
    }

    func create(_ submission: DeductionSubmission) async throws {
        guard let household = householdID, let year = financialYear else { throw WriteError.notLoaded }
        try await run {
            try await service.create(submission, householdID: household, financialYear: year)
        }
    }

    func update(id: String, _ write: DeductionWrite) async throws {
        try await run { try await service.update(id: id, write) }
    }

    func delete(id: String) async throws { try await run { try await service.delete(id: id) } }

    /// Files `deduction` under `groupID` (nil takes it out of its group), writing the whole
    /// row back with only its group changed.
    func move(_ deduction: Deduction, to groupID: String?) async {
        moveError = nil
        do { try await update(id: deduction.id, DeductionWrite(moving: deduction, to: groupID)) } catch {
            moveError = "Could not move this deduction. Please try again."
        }
    }

    func createGroup(memberID: String, name: String) async throws {
        guard let household = householdID, let year = financialYear else { throw WriteError.notLoaded }
        try await run {
            try await service.createGroup(
                memberID: memberID, name: name, householdID: household, financialYear: year)
        }
    }

    func updateGroup(id: String, memberID: String, name: String) async throws {
        try await run { try await service.updateGroup(id: id, memberID: memberID, name: name) }
    }

    func deleteGroup(id: String) async throws {
        try await run { try await service.deleteGroup(id: id) }
    }

    func attachReceipt(
        deductionID: String, file: UploadRules.PreparedFile, existing: DeductionReceipt?
    ) async throws {
        guard let household = householdID else { throw WriteError.notLoaded }
        try await run {
            try await service.attach(
                householdID: household, deductionID: deductionID, file: file, existing: existing)
        }
    }

    func removeReceipt(_ receipt: DeductionReceipt) async throws {
        try await run { try await service.removeReceipt(receipt) }
    }

    // MARK: Receipts

    /// The handlers a single add form's attachment calls into. A read suggests one of
    /// `memberID`'s groups; pass nil where the form's group is already settled.
    func attachmentHandlers(suggestingFor memberID: String?) -> ReceiptAttachment.Handlers {
        let service = service
        let context = context
        return ReceiptAttachment.Handlers(
            upload: { deductionID, file in
                guard let household = context.snapshot.household else { throw NestError(.unknown) }
                return try await service.uploadPending(
                    householdID: household, deductionID: deductionID, file: file)
            },
            discard: { await service.discardUnreferenced(path: $0) },
            read: { path, category in
                await service.extract(
                    path: path, category: category, financialYear: context.snapshot.financialYear,
                    memberID: memberID, groups: context.groups(for: memberID))
            })
    }

    /// The member's receipt queue, shared by every Deductions screen.
    func queue(for memberID: String) -> UploadQueue<DeductionDraft> {
        reviews.queue(for: memberID, service: service)
    }

    /// Adds receipts picked on the Add card to `memberID`'s queue as `category`; returns
    /// how many were left out for being over the batch limit.
    @discardableResult
    func addReceipts(
        _ files: [UploadRules.PickedFile], memberID: String, category: DeductionCategory
    ) -> Int {
        ledger.expect(category)
        return queue(for: memberID).add(files)
    }

    /// Takes the files shared into the app from other apps into the signed-in member's
    /// queue as work expenses; returns the ids of those kept on device, which the caller
    /// removes from the inbox. Files over the batch limit, or that could not be kept, are
    /// left there. Nothing is taken until the signed-in member is known.
    func receiveShared(_ items: [ShareInbox.Item]) -> [String] {
        guard let member = state.value?.currentMemberID, !items.isEmpty else { return [] }
        let queue = queue(for: member)
        let fitting = items.prefix(queue.room)
        let files = fitting.compactMap { item -> (String, UploadRules.PickedFile)? in
            guard let copy = Self.copyToTemporary(item.fileURL, name: item.name) else { return nil }
            return (item.id, UploadRules.PickedFile(name: item.name, url: copy))
        }
        ledger.expect(.workExpense)
        queue.add(files.map(\.1), leftOut: items.count - fitting.count)
        var taken: [String] = []
        for (file, queued) in zip(files, queue.items.suffix(files.count)) {
            if reviews.isKept(queued.id, memberID: member) {
                taken.append(file.0)
            } else {
                queue.remove(queued.id)
            }
        }
        return taken
    }

    /// Keeps a receipt left on one of `memberID`'s add forms as a draft in their queue.
    func adopt(_ left: LeftReceipt, memberID: String) {
        reviews.adopt(left, memberID: memberID, service: service)
    }

    /// Leaves the screen: unsaved receipts stay queued, and saved rows are dropped.
    func close() { reviews.clearSaved() }

    /// A copy of a picked or shared file the queue can read after the source goes away.
    nonisolated static func copyToTemporary(_ url: URL, name: String) -> URL? {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("receipts-\(UUID().uuidString)", isDirectory: true)
        let target = directory.appendingPathComponent((name as NSString).lastPathComponent)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try FileManager.default.copyItem(at: url, to: target)
            return target
        } catch { return nil }
    }
}
