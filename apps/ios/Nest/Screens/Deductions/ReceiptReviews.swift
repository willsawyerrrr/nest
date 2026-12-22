import Foundation

/// A receipt left on an add form that was neither saved nor cancelled, handed to the
/// member's queue so it stays as a draft.
struct LeftReceipt: Sendable {
    /// The id the receipt is filed under, which its deduction keeps.
    let id: String
    let file: UploadRules.PickedFile
    /// Where the file is stored, or nil when it was still uploading.
    let path: String?
    let readable: Bool
    let category: DeductionCategory
    let groupID: String?
    /// How reading it ended, or nil when it had not.
    let outcome: DeductionExtractionOutcome?

    /// The queue item that carries on from where the form got to.
    var item: QueueItem<DeductionDraft> {
        var item = QueueItem<DeductionDraft>(id: id, file: file, path: path, readable: readable)
        guard path != nil, let outcome else { return item }
        switch DeductionExtractor.readResult(outcome) {
        case .read(let draft):
            item.status = .ready
            item.value = draft
        case .unsupported(let message):
            item.status = .unsupported
            item.value = DeductionDraft(extraction: nil)
            item.message = message
        case .failed(let message), .halt(let message):
            item.status = .failed
            item.message = message
        }
        return item
    }
}

/// The receipts awaiting review, held for the life of the app and kept on device, so
/// every Deductions screen shows the same queue and closing one, or the app, loses
/// nothing. Scoped by signed-in user, then by the member the receipts are for.
@MainActor
final class ReceiptReviews {
    static let shared = ReceiptReviews(directory: defaultDirectory)

    nonisolated static var defaultDirectory: URL {
        URL.applicationSupportDirectory
            .appendingPathComponent(Bundle.main.bundleIdentifier ?? "Nest", isDirectory: true)
            .appendingPathComponent("PendingReceipts", isDirectory: true)
    }

    /// One signed-in user's queues, and what their handlers read.
    @MainActor
    final class User {
        let ledger = DeductionCategoryLedger()
        let context = DeductionsContext()
        private let directory: URL
        private var members: [String: (queue: UploadQueue<DeductionDraft>, storage: ReceiptReviewStorage)] = [:]

        fileprivate init(directory: URL) { self.directory = directory }

        /// `memberID`'s queue, restored from disk on first use. An interrupted upload or
        /// read starts again; a file already stored is not stored twice.
        func queue(for memberID: String, service: DeductionsService) -> UploadQueue<DeductionDraft> {
            member(memberID, service: service).queue
        }

        /// Whether `id` is saved on device, so its source can be let go.
        func isKept(_ id: String, memberID: String) -> Bool {
            members[memberID]?.storage.keptIDs.contains(id) ?? false
        }

        /// Queues a receipt left on an add form, whatever the batch limit.
        func adopt(_ left: LeftReceipt, memberID: String, service: DeductionsService) {
            ledger.record(left.id, category: left.category, groupID: left.groupID)
            queue(for: memberID, service: service).adopt(left.item)
        }

        /// Drops the rows already saved, as when the screen is left.
        func clearSaved() { for member in members.values { member.queue.clearSaved() } }

        private func member(_ memberID: String, service: DeductionsService)
            -> (queue: UploadQueue<DeductionDraft>, storage: ReceiptReviewStorage)
        {
            if let existing = members[memberID] { return existing }
            let context = context
            let ledger = ledger
            let storage = ReceiptReviewStorage(
                directory: directory.appendingPathComponent(memberID, isDirectory: true))
            let restored = storage.load()
            for entry in restored {
                ledger.record(entry.id, category: entry.category, groupID: entry.groupID)
            }
            let queue = UploadQueue<DeductionDraft>(
                handlers: UploadHandlers(
                    upload: { id, file in
                        guard let household = context.snapshot.household else { throw NestError(.unknown) }
                        return try await service.uploadPending(
                            householdID: household, deductionID: id, file: file)
                    },
                    discard: { await service.discardUnreferenced(path: $0) },
                    read: { path in
                        DeductionExtractor.readResult(
                            await service.extract(
                                path: path, category: ledger.category(forPath: path),
                                financialYear: context.snapshot.financialYear,
                                memberID: memberID, groups: context.groups(for: memberID)))
                    },
                    blank: { DeductionDraft(extraction: nil) },
                    unsupportedMessage: DeductionExtractor.unsupportedMessage),
                mintID: { ledger.mint() },
                restoring: restored.map { $0.item(file: storage.fileURL(id: $0.id, name: $0.name)) },
                onChange: { items in storage.save(items, ledger: ledger) })
            members[memberID] = (queue, storage)
            return (queue, storage)
        }
    }

    private let directory: URL
    private var users: [String: User] = [:]

    init(directory: URL) { self.directory = directory }

    func user(_ id: String) -> User {
        if let existing = users[id] { return existing }
        let user = User(directory: directory.appendingPathComponent(id, isDirectory: true))
        users[id] = user
        return user
    }
}

/// One member's unsaved receipts on disk: `items.json`, and under `files/<id>/` a copy
/// of each file not yet uploaded.
@MainActor
final class ReceiptReviewStorage {
    struct Entry: Codable {
        let id: String
        let name: String
        let category: DeductionCategory
        let groupID: String?
        let path: String?
        let status: QueueStatus
        let extraction: DeductionExtraction?
        let message: String?
        let readable: Bool
        let retryable: Bool

        /// The queue item to carry on with: one that was waiting or being read waits again.
        func item(file: URL) -> QueueItem<DeductionDraft> {
            let resumed = status == .reading ? .queued : status
            return QueueItem(
                id: id, file: UploadRules.PickedFile(name: name, url: file), status: resumed,
                path: path, value: resumed.isDraft ? DeductionDraft(extraction: extraction) : nil,
                message: message, retryable: retryable, readable: readable)
        }
    }

    /// An entry that decodes to nil rather than failing the whole list.
    private struct Lossy: Decodable {
        let entry: Entry?
        init(from decoder: any Decoder) throws { entry = try? Entry(from: decoder) }
    }

    /// The ids last written, each with its file on disk or already uploaded.
    private(set) var keptIDs: Set<String> = []

    private let directory: URL
    /// Off when the stored list exists but cannot be read, so it is never written over.
    private var writable = true
    private var fileManager: FileManager { .default }
    private var list: URL { directory.appendingPathComponent("items.json") }

    init(directory: URL) { self.directory = directory }

    func fileURL(id: String, name: String) -> URL {
        folder(id).appendingPathComponent((name as NSString).lastPathComponent)
    }

    private func folder(_ id: String) -> URL {
        directory.appendingPathComponent("files", isDirectory: true)
            .appendingPathComponent(id, isDirectory: true)
    }

    /// The stored entries. A list that is not valid is set aside, leaving its files.
    func load() -> [Entry] {
        guard fileManager.fileExists(atPath: list.path) else { return [] }
        guard let data = try? Data(contentsOf: list) else {
            Log.app.warning("Pending receipts unavailable")
            writable = false
            return []
        }
        guard let decoded = try? JSONDecoder().decode([Lossy].self, from: data) else {
            Log.app.warning("Pending receipts unreadable")
            let aside = directory.appendingPathComponent("items-\(UUID().uuidString).unreadable.json")
            do { try fileManager.moveItem(at: list, to: aside) } catch { writable = false }
            return []
        }
        let entries = decoded.compactMap(\.entry).filter { UUID(uuidString: $0.id) != nil }
        keptIDs = Set(entries.map(\.id))
        return entries
    }

    /// Writes every unsaved item, copying in each file not yet uploaded and deleting the
    /// copies no longer needed. An item whose file cannot be copied is left out.
    func save(_ items: [QueueItem<DeductionDraft>], ledger: DeductionCategoryLedger) {
        guard writable else { return }
        let entries = items.filter { $0.status != .saved && ($0.path != nil || keepFile($0)) }.map {
            Entry(
                id: $0.id, name: $0.file.name, category: ledger.category(forID: $0.id),
                groupID: ledger.groupID(forID: $0.id), path: $0.path, status: $0.status,
                extraction: $0.value?.extraction, message: $0.message, readable: $0.readable,
                retryable: $0.retryable)
        }
        do {
            try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
            var options: Data.WritingOptions = .atomic
            #if os(iOS)
                options.insert(.completeFileProtectionUntilFirstUserAuthentication)
            #endif
            try JSONEncoder().encode(entries).write(to: list, options: options)
        } catch {
            Log.app.failure("Pending receipts not saved", error)
            return
        }
        let waiting = Set(entries.filter { $0.path == nil }.map(\.id))
        let ids = Set(entries.map(\.id))
        for id in keptIDs.union(ids).subtracting(waiting) { try? fileManager.removeItem(at: folder(id)) }
        keptIDs = ids
    }

    private func keepFile(_ item: QueueItem<DeductionDraft>) -> Bool {
        let target = fileURL(id: item.id, name: item.file.name)
        if fileManager.fileExists(atPath: target.path) { return true }
        do {
            try fileManager.createDirectory(at: folder(item.id), withIntermediateDirectories: true)
            try fileManager.copyItem(at: item.file.url, to: target)
            return true
        } catch {
            // A restored item whose copy has gone still shows, as one that cannot be uploaded.
            return keptIDs.contains(item.id)
        }
    }
}
