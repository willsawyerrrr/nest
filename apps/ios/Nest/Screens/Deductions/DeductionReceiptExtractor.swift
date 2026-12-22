import Foundation
import FoundationModels

/// Why an on-device receipt read was not accepted. The router sends the document to the
/// server on any of them.
enum ReceiptReadError: Error, Equatable, Sendable {
    /// The text could not be recognised confidently enough to trust a reading.
    case lowConfidence
    /// The prompt does not fit the model's context window.
    case tooLong
    /// The model reported a document that is not a receipt; the server gives that verdict.
    case notReceiptClaimed
    /// The reading is not traceable to the document; `reasons` names each failed check.
    case doubtful(reasons: [String])
    /// The model is not available.
    case modelUnavailable
}

/// Reads a deduction receipt on-device: the text comes from the PDF's text layer or Vision
/// OCR, the system language model reports each field as printed, and `ReceiptReading`
/// converts it as the server does. Only a reading every value of which is found in the
/// document is returned; any doubt throws, leaving the receipt to the server. An accepted
/// reading is then matched to one of the request's groups.
struct DeductionReceiptExtractor: OnDeviceExtractor {
    /// OCR below this mean confidence is not trusted.
    static let minimumConfidence = 0.6

    var readText: @Sendable (Data) async throws -> DocumentText.Reading = { try await DocumentText.read($0) }
    var generate: @Sendable (ReceiptPrompt) async throws -> RawReceiptFields = { prompt in
        try await OnDeviceReceiptModel.read(prompt)
    }
    /// The number of the group chosen, or 0 for none.
    var chooseGroup: @Sendable (ReceiptGroupPrompt) async throws -> Int = { prompt in
        try await OnDeviceReceiptModel.chooseGroup(prompt)
    }

    /// The receipt's fields, or a thrown error that leaves the document to the server: the
    /// text could not be read confidently, the prompt does not fit the context window, the
    /// model called it not a receipt, or the reading is not traceable to the document.
    func extract(_ request: OnDeviceRequest) async throws -> DeductionExtraction {
        let text = try await readText(request.data)
        guard text.confidence >= Self.minimumConfidence else { throw ReceiptReadError.lowConfidence }
        let prompt = ReceiptPrompt(
            category: request.category ?? .workExpense, document: text.text)
        let raw = try await generate(prompt)
        guard raw.isReceipt else { throw ReceiptReadError.notReceiptClaimed }
        let doubts = ReceiptCheck.doubts(raw, in: text.text, financialYear: request.financialYear)
        guard doubts.isEmpty else { throw ReceiptReadError.doubtful(reasons: doubts) }
        var extraction = raw.reading(financialYear: request.financialYear).extraction
        extraction.groupID = await groupID(for: extraction, document: text.text, request: request)
        return extraction
    }

    /// The group the receipt clearly belongs to. No plausible group, a donation, a number not
    /// offered and any failure all give nil, leaving the reading as it is.
    private func groupID(
        for extraction: DeductionExtraction, document: String, request: OnDeviceRequest
    ) async -> String? {
        guard request.category != .donation else { return nil }
        let groups = ReceiptGroupCheck.plausible(
            request.groups, merchant: extraction.description, document: document)
        guard !groups.isEmpty else { return nil }
        do {
            let number = try await chooseGroup(
                ReceiptGroupPrompt(extraction: extraction, document: document, groups: groups))
            return (1...groups.count).contains(number) ? groups[number - 1].id : nil
        } catch {
            Log.app.failure("On-device group match failed", error)
            return nil
        }
    }
}

/// The system language model's reading of a receipt.
enum OnDeviceReceiptModel {
    /// Asks the system model for the receipt's fields. Throws when it is not ready, the
    /// prompt does not fit its context window (checked up front, and again by the model,
    /// which throws if the count was short), or generation fails.
    static func read(_ prompt: ReceiptPrompt) async throws -> RawReceiptFields {
        let model = SystemLanguageModel.default
        guard case .available = model.availability else { throw ReceiptReadError.modelUnavailable }
        guard prompt.fits(contextSize: model.contextSize) else { throw ReceiptReadError.tooLong }
        let session = LanguageModelSession(model: model, instructions: prompt.instructions)
        let generated = try await session.respond(
            to: prompt.document, generating: GeneratedReceipt.self,
            options: GenerationOptions(samplingMode: .greedy)
        ).content
        return RawReceiptFields(
            isReceipt: generated.isReceipt, notReceiptReason: generated.notReceiptReason,
            description: generated.description, deductionDate: generated.deductionDate,
            amount: generated.amount)
    }

    /// Asks the system model which group a receipt belongs to. Throws when it is not ready,
    /// the prompt does not fit its context window, or generation fails.
    static func chooseGroup(_ prompt: ReceiptGroupPrompt) async throws -> Int {
        let model = SystemLanguageModel.default
        guard case .available = model.availability else { throw ReceiptReadError.modelUnavailable }
        guard prompt.fits(contextSize: model.contextSize) else { throw ReceiptReadError.tooLong }
        let session = LanguageModelSession(model: model, instructions: prompt.instructions)
        return try await session.respond(
            to: prompt.request, generating: GeneratedGroupChoice.self,
            options: GenerationOptions(samplingMode: .greedy)
        ).content.option
    }
}

/// The structure the model fills in; every field is nullable so a receipt that does
/// not show one yields null, not an invention.
@Generable
private struct GeneratedReceipt {
    @Guide(description: "True when the document is the kind of receipt described; false for anything else.")
    var isReceipt: Bool
    @Guide(description: "What the document is, when it is not a receipt. Null otherwise.")
    var notReceiptReason: String?
    @Guide(description: "The name described in the instructions, as printed. Null when the receipt does not show it.")
    var description: String?
    @Guide(description: "The date of purchase exactly as printed. Null when the receipt does not show it.")
    var deductionDate: String?
    @Guide(description: "The total amount paid, as printed. Null when the receipt does not show it.")
    var amount: String?
}

@Generable
private struct GeneratedGroupChoice {
    @Guide(description: "The number of the option that applies.")
    var option: Int
}
