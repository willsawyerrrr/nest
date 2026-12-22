import Foundation
import Observation

/// Attaching a receipt to a deduction being added, and reading the figures off it,
/// mirroring the PWA's `useDeductionAttachment`. Any type of file attaches; one the
/// model cannot read is stored with a note and the figures are typed by hand.
///
/// The file is stored before the deduction row exists, under the id minted when the
/// form opened, so it lands inside the prefix the row is eventually written under.
/// Picking another file replaces the first. A file the member removes, replaces or
/// cancels is deleted again, best effort; one left behind when the screen closes is handed
/// to `onLeave`, or deleted where there is none.
@MainActor @Observable
final class ReceiptAttachment {
    /// Where attaching the receipt and reading it has got to.
    enum State: Equatable {
        case idle, uploading, reading
        case read(filledNothing: Bool)
        case failure(DeductionExtractionOutcome)
    }

    /// What storing, discarding and reading a receipt call into.
    struct Handlers: Sendable {
        var upload: @Sendable (_ deductionID: String, _ file: UploadRules.PreparedFile) async throws -> String
        var discard: @Sendable (_ path: String) async -> Void
        var read: @Sendable (_ path: String, _ category: DeductionCategory) async -> DeductionExtractionOutcome
    }

    static let uploadFailedMessage =
        "Could not upload this receipt. Try again, or enter the details by hand."

    /// The id the receipt is filed under; a new one once a receipt is handed to `onLeave`.
    private(set) var deductionID: String
    private(set) var path: String?
    private(set) var state: State = .idle

    private let handlers: Handlers
    private let onLeave: ((LeftReceipt) -> Void)?
    private var pending: String?
    /// The file being stored, then the stored file and whether the model can read it.
    private var picked: UploadRules.PickedFile?
    private var file: UploadRules.PickedFile?
    private var readable = true
    private var outcome: DeductionExtractionOutcome?
    /// Counts what supersedes an upload or read in flight.
    private var attempt = 0
    private var saving = false
    private var cancelled = false
    /// Where the receipt was headed when the form closed during a save.
    private var leaving: (category: DeductionCategory, groupID: String?)?

    init(
        handlers: Handlers, deductionID: String = UUID().uuidString.lowercased(),
        onLeave: ((LeftReceipt) -> Void)? = nil
    ) {
        self.handlers = handlers
        self.deductionID = deductionID
        self.onLeave = onLeave
    }

    /// Whether the receipt is being stored or read, so the picker holds still.
    var busy: Bool { state == .uploading || state == .reading }

    /// Stores a newly picked file, replacing any already attached, and reads it with
    /// `category` and `onExtracted` (which applies the read to the form's fields).
    func add(
        _ file: UploadRules.PickedFile, category: @MainActor () -> DeductionCategory,
        onExtracted: @MainActor (DeductionExtraction) -> Bool
    ) async {
        attempt += 1
        let mine = attempt
        state = .uploading
        picked = file
        let prepared = await Task.detached { UploadRules.prepare(file) }.value
        guard mine == attempt else { return }
        let ready: UploadRules.PreparedFile
        switch prepared {
        case .tooLarge(let message):
            state = .failure(.failed(message))
            return
        case .unreadable:
            state = .failure(.failed(Self.uploadFailedMessage))
            return
        case .ready(let file): ready = file
        }
        let stored: String
        do { stored = try await handlers.upload(deductionID, ready) } catch {
            guard mine == attempt else { return }
            state = .failure(.failed(Self.uploadFailedMessage))
            return
        }
        guard mine == attempt else {
            await handlers.discard(stored)
            return
        }
        let replaced = pending
        pending = stored
        path = stored
        self.file = file
        readable = ready.readable
        outcome = nil
        if let replaced { Task { await handlers.discard(replaced) } }

        guard ready.readable else {
            let unsupported = DeductionExtractionOutcome.unsupported(DeductionExtractor.unsupportedMessage)
            outcome = unsupported
            state = .failure(unsupported)
            return
        }
        state = .reading
        let outcome = await handlers.read(stored, category())
        guard mine == attempt, pending == stored else { return }
        self.outcome = outcome
        if case .read(let extraction) = outcome {
            state = .read(filledNothing: !onExtracted(extraction))
        } else {
            state = .failure(outcome)
        }
    }

    /// Removes the stored file, deleting its object.
    func remove() async {
        let removed = pending
        pending = nil
        path = nil
        state = .idle
        if let removed { await handlers.discard(removed) }
    }

    /// Marks a save under way: closing the form waits for how it ends.
    func beginSave() { saving = true }

    /// Marks the stored file saved, so leaving the form no longer touches it.
    func keep() {
        saving = false
        cancelled = false
        leaving = nil
        pending = nil
    }

    /// Marks the save failed, then deletes the receipt if the form was cancelled meanwhile,
    /// or hands it over if the form closed.
    func saveFailed() {
        saving = false
        if cancelled {
            cancelled = false
            leaving = nil
            abandon()
            return
        }
        guard let left = leaving else { return }
        leaving = nil
        leave(category: left.category, groupID: left.groupID)
    }

    /// Deletes the stored file nothing references; called when the form is cancelled.
    /// During a save it waits for how that ends.
    func abandon() {
        if saving {
            cancelled = true
            return
        }
        attempt += 1
        state = .idle
        path = nil
        guard let abandoned = pending else { return }
        pending = nil
        Task { await handlers.discard(abandoned) }
    }

    /// Hands a receipt neither saved nor cancelled to `onLeave`; called when the form
    /// disappears. After `keep` or `abandon` there is none.
    func leave(category: DeductionCategory, groupID: String?) {
        if saving {
            leaving = (category, groupID)
            return
        }
        let uploading = state == .uploading
        guard let onLeave, let file = uploading ? picked : file, uploading || pending != nil else {
            abandon()
            return
        }
        let left = LeftReceipt(
            id: deductionID, file: file, path: uploading ? nil : pending,
            readable: uploading || readable, category: category, groupID: groupID,
            outcome: uploading ? nil : outcome)
        // A file being replaced goes; the one taking its place is handed over.
        if !uploading { pending = nil }
        abandon()
        deductionID = UUID().uuidString.lowercased()
        onLeave(left)
    }
}
