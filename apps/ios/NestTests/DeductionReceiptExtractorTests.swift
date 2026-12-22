import CoreGraphics
import CoreText
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import Nest

/// The extraction pipeline around the model, with the model replaced by a stub; synthetic
/// receipts only. The live system model is not exercised here.
@Suite struct DeductionReceiptExtractorTests {
    private struct Boom: Error {}

    private func request(category: DeductionCategory? = .workExpense) -> OnDeviceRequest {
        OnDeviceRequest(name: "r.pdf", data: Data(), financialYear: 2026, category: category)
    }

    private func extractor(
        text: String = ReceiptCheckTests.receipt, confidence: Double = 1,
        model: RawReceiptFields
    ) -> DeductionReceiptExtractor {
        DeductionReceiptExtractor(
            readText: { _ in .init(text: text, confidence: confidence) }, generate: { _ in model })
    }

    private let good = RawReceiptFields(
        isReceipt: true, description: "Officeworks", deductionDate: "06/07/2025", amount: "$1,124.50")

    @Test func aGroundedReadingIsReturned() async throws {
        let result = try await extractor(model: good).extract(request())
        #expect(
            result
                == DeductionExtraction(
                    description: "Officeworks", deductionDate: "2025-07-06", amountCents: 112450))
    }

    @Test func aFieldTheModelLeftNullStaysBlank() async throws {
        let raw = RawReceiptFields(isReceipt: true, amount: "$1,124.50")
        let result = try await extractor(model: raw).extract(request())
        #expect(result == DeductionExtraction(amountCents: 112450))
    }

    @Test func aReadingNotInTheDocumentIsRefused() async {
        var raw = good
        raw.amount = "$1,142.50"
        await #expect(throws: ReceiptReadError.doubtful(reasons: ["amount is not in the document"])) {
            try await extractor(model: raw).extract(request())
        }
    }

    @Test func lowConfidenceTextIsRefusedBeforeTheModelRuns() async {
        let neverRuns = DeductionReceiptExtractor(
            readText: { _ in .init(text: "x", confidence: 0.2) },
            generate: { _ in Issue.record("model ran"); return RawReceiptFields(isReceipt: true) })
        await #expect(throws: ReceiptReadError.lowConfidence) { try await neverRuns.extract(request()) }
    }

    @Test func aNotReceiptClaimIsLeftToTheServer() async {
        let raw = RawReceiptFields(isReceipt: false, notReceiptReason: "A boarding pass")
        await #expect(throws: ReceiptReadError.notReceiptClaimed) {
            try await extractor(model: raw).extract(request())
        }
    }

    @Test func aModelFailureIsPropagated() async {
        let failing = DeductionReceiptExtractor(
            readText: { _ in .init(text: ReceiptCheckTests.receipt, confidence: 1) },
            generate: { _ in throw Boom() })
        await #expect(throws: Boom.self) { try await failing.extract(request()) }
    }

    @Test func theRouterFallsBackToTheServerOnAnyRefusal() async {
        let router = OnDeviceExtraction<DeductionExtraction>(
            extractors: [extractor(model: RawReceiptFields(isReceipt: true))], isModelReady: { true })
        let result = await router.read(path: "h/r.pdf", financialYear: 2026, category: .workExpense) {
            Data()
        }
        #expect(result == nil)
    }

    /// Only the second is plausible for `ReceiptCheckTests.receipt`.
    private let groups = [
        ReceiptGroup(id: "g1", name: "Melbourne trip"),
        ReceiptGroup(
            id: "g2", name: "Stationery",
            payments: [.init(description: "Officeworks", date: "2025-07-01")]),
    ]

    private func matched(
        category: DeductionCategory = .workExpense, groups: [ReceiptGroup]? = nil,
        choose: @escaping @Sendable (ReceiptGroupPrompt) async throws -> Int
    ) async throws -> DeductionExtraction {
        var extractor = extractor(model: good)
        extractor.chooseGroup = choose
        var request = request(category: category)
        request.groups = groups ?? self.groups
        return try await extractor.extract(request)
    }

    private var ungrouped: DeductionExtraction {
        DeductionExtraction(
            description: "Officeworks", deductionDate: "2025-07-06", amountCents: 112450)
    }

    @Test func theChosenGroupIsAddedToTheReading() async throws {
        var expected = ungrouped
        expected.groupID = "g2"
        let result = try await matched { prompt in
            #expect(!prompt.request.contains("Melbourne"))
            return 1
        }
        #expect(result == expected)
    }

    @Test(arguments: [0, -1, 2, Int.max, Int.min])
    func noChoiceOrAnUnknownNumberIsNoGroup(number: Int) async throws {
        #expect(try await matched { _ in number } == ungrouped)
    }

    @Test func aFailedMatchLeavesTheReadingAsItIs() async throws {
        #expect(try await matched { _ in throw Boom() } == ungrouped)
        #expect(try await matched { _ in throw ReceiptReadError.tooLong } == ungrouped)
    }

    @Test func noGroupIsAskedForWithoutAPlausibleOneOrOnADonation() async throws {
        let asked: @Sendable (ReceiptGroupPrompt) async throws -> Int = { _ in
            Issue.record("asked for a group")
            return 1
        }
        #expect(try await matched(groups: [], choose: asked) == ungrouped)
        #expect(try await matched(groups: [groups[0]], choose: asked) == ungrouped)
        #expect(try await matched(category: .donation, choose: asked) == ungrouped)
    }

    @Test func groupsNeverChangeTheReceiptPrompt() async throws {
        for groups in [[], groups] {
            var extractor = extractor(model: good)
            let raw = good
            extractor.generate = { prompt in
                #expect(
                    prompt
                        == ReceiptPrompt(category: .workExpense, document: ReceiptCheckTests.receipt))
                return raw
            }
            extractor.chooseGroup = { _ in 0 }
            var request = request()
            request.groups = groups
            _ = try await extractor.extract(request)
        }
    }

    @Test func theGroupPromptNumbersEachGroupWithItsPayments() {
        let prompt = ReceiptGroupPrompt(
            extraction: ungrouped, document: "Total $1,124.50",
            groups: groups + [ReceiptGroup(id: "g3", name: "Two\nlines")])
        #expect(prompt.request.contains("Merchant: Officeworks\nDate: 2025-07-06"))
        #expect(prompt.request.contains("\n1. Melbourne trip (no payments yet)"))
        #expect(prompt.request.contains("\n0. No group\n"))
        #expect(prompt.request.contains("\n2. Stationery (payments: Officeworks on 2025-07-01)"))
        #expect(prompt.request.contains("\n3. Two lines (no payments yet)"))
        #expect(!prompt.request.contains("g1"))
    }

    @Test func onlyGroupsTheReceiptPointsToArePlausible() {
        func plausible(_ group: ReceiptGroup, _ merchant: String?, _ document: String = "") -> Bool {
            !ReceiptGroupCheck.plausible([group], merchant: merchant, document: document).isEmpty
        }
        func paid(_ description: String) -> ReceiptGroup {
            ReceiptGroup(id: "g", name: "x", payments: [.init(description: description, date: "2026-08-01")])
        }
        #expect(plausible(paid("Adobe Systems"), "ADOBE SYSTEMS SOFTWARE IRELAND LTD"))
        #expect(plausible(paid("JB HiFi"), "JB Hi-Fi"))
        #expect(!plausible(paid("Adobe Systems Pty Ltd"), "Figma Systems Pty Ltd"))
        #expect(!plausible(paid("Adobe"), nil, "Adobe"))
        #expect(plausible(ReceiptGroup(id: "g", name: "Melbourne trip"), nil, "Collins St MELBOURNE"))
        #expect(!plausible(ReceiptGroup(id: "g", name: "Phone bill 2026"), "Optus", "Phone bill 2026"))
    }

    @Test func groupsThatDoNotFitTheContextWindowAreNotAskedAbout() {
        let document = String(repeating: "x", count: 20_000)
        #expect(
            ReceiptGroupPrompt(extraction: ungrouped, document: document, groups: groups)
                .fits(contextSize: 4096))
        let many = (1...400).map { ReceiptGroup(id: "\($0)", name: String(repeating: "n", count: 80)) }
        #expect(
            !ReceiptGroupPrompt(extraction: ungrouped, document: "", groups: many)
                .fits(contextSize: 8192))
    }

    @Test func theCategoryShapesThePrompt() {
        let donation = ReceiptPrompt(category: .donation, document: "d")
        #expect(donation.instructions.contains("deductible gift recipient"))
        #expect(donation.instructions.contains("exactly as printed"))
        let fees = ReceiptPrompt(category: .taxAgentFees, document: "d")
        #expect(fees.instructions.contains("tax agent or accountant fees"))
    }

    @Test func aPromptFitsOnlyWithinTheContextWindow() {
        let short = ReceiptPrompt(category: .workExpense, document: "Total 5.00")
        let long = ReceiptPrompt(
            category: .workExpense, document: String(repeating: "x", count: 20_000))
        #expect(short.fits(contextSize: 4096))
        #expect(!long.fits(contextSize: 4096))
        #expect(long.fits(contextSize: 32_768))
    }
}

/// Reads text back out of synthetic documents drawn here.
@Suite struct DocumentTextTests {
    private static let lines = ["OFFICEWORKS", "Tax Invoice", "Total $124.50"]

    private static func draw(_ context: CGContext, height: CGFloat) {
        for (index, line) in lines.enumerated() {
            let attributed = NSAttributedString(
                string: line,
                attributes: [
                    kCTFontAttributeName as NSAttributedString.Key: CTFontCreateWithName(
                        "Helvetica" as CFString, 36, nil)
                ])
            context.textPosition = CGPoint(x: 40, y: height - 80 - CGFloat(index) * 60)
            CTLineDraw(CTLineCreateWithAttributedString(attributed), context)
        }
    }

    static func pdf() -> Data {
        let data = NSMutableData()
        var box = CGRect(x: 0, y: 0, width: 600, height: 400)
        let context = CGContext(consumer: CGDataConsumer(data: data)!, mediaBox: &box, nil)!
        context.beginPDFPage(nil)
        draw(context, height: 400)
        context.endPDFPage()
        context.closePDF()
        return data as Data
    }

    static func png() -> Data {
        let context = CGContext(
            data: nil, width: 900, height: 500, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 900, height: 500))
        context.setFillColor(CGColor(gray: 0, alpha: 1))
        draw(context, height: 500)
        let data = NSMutableData()
        let destination = CGImageDestinationCreateWithData(
            data, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, context.makeImage()!, nil)
        CGImageDestinationFinalize(destination)
        return data as Data
    }

    @Test func aPDFsTextLayerIsReadWithoutRecognition() async throws {
        let reading = try await DocumentText.read(Self.pdf())
        #expect(reading.confidence == 1)
        #expect(reading.text.contains("OFFICEWORKS"))
        #expect(reading.text.contains("$124.50"))
    }

    /// False on a virtualised Mac, as CI's is: Vision has no backend there for its text
    /// recognition models.
    private static var canRecognise: Bool {
        #if os(macOS)
            var isVirtual: Int32 = 0
            var size = MemoryLayout<Int32>.size
            sysctlbyname("kern.hv_vmm_present", &isVirtual, &size, nil, 0)
            return isVirtual == 0
        #else
            return true
        #endif
    }

    @Test(.enabled(if: DocumentTextTests.canRecognise)) func anImageIsRecognised() async throws {
        let reading = try await DocumentText.read(Self.png())
        #expect(reading.text.uppercased().contains("OFFICEWORKS"))
        #expect(reading.text.contains("124.50"))
    }

    @Test func somethingThatIsNotADocumentIsUnreadable() async {
        await #expect(throws: DocumentTextError.unreadable) {
            try await DocumentText.read(Data("not a document".utf8))
        }
    }
}
