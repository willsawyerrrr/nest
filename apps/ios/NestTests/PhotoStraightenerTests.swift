import CoreGraphics
import CoreText
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
import Vision

@testable import Nest

@Suite struct PhotoStraightenerTests {
    private static let lines = [
        "Officeworks Fortitude Valley", "Tax invoice number 481516", "Wireless keyboard 89.00",
        "Notebook ruled A5 pack 12.50", "Total including GST 101.50", "Paid by card 6 July 2026",
    ]

    /// Whether Vision can recognise text here; a virtual machine may lack its models.
    private static let recognisesText: Bool = {
        guard let image = try? page(tilted: 0) else { return false }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        try? VNImageRequestHandler(cgImage: image).perform([request])
        return request.results?.isEmpty == false
    }()

    /// A white page of text, turned anticlockwise by `degrees`.
    private static func page(tilted degrees: Double, text: [String] = lines) throws -> CGImage {
        let (width, height) = (1000, 1000)
        let context = try #require(
            CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.translateBy(x: 500, y: 500)
        context.rotate(by: degrees * .pi / 180)
        context.translateBy(x: -500, y: -500)
        let font = CTFontCreateWithName("Helvetica" as CFString, 36, nil)
        for (index, line) in text.enumerated() {
            let string = NSAttributedString(
                string: line, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
            context.textPosition = CGPoint(x: 230, y: 720 - 80 * index)
            CTLineDraw(CTLineCreateWithAttributedString(string), context)
        }
        return try #require(context.makeImage())
    }

    private func png(_ image: CGImage, orientation: Int = 1) throws -> Data {
        let output = NSMutableData()
        let destination = try #require(
            CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(
            destination, image, [kCGImagePropertyOrientation: orientation] as CFDictionary)
        #expect(CGImageDestinationFinalize(destination))
        return output as Data
    }

    private func size(_ jpeg: Data) throws -> CGSize {
        #expect(jpeg.starts(with: [0xFF, 0xD8, 0xFF]))
        let source = try #require(CGImageSourceCreateWithData(jpeg as CFData, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        return CGSize(width: image.width, height: image.height)
    }

    @Test(.enabled(if: recognisesText), arguments: [-12.0, 8.0]) func aTiltedPhotoIsLevelled(degrees: Double) async throws {
        let straightened = try #require(
            await StraightenedPhoto.jpeg(png(Self.page(tilted: degrees))))
        #expect(await StraightenedPhoto.jpeg(straightened) == nil)
        let text = try await DocumentText.read(straightened).text
        #expect(text.contains("Total including GST 101.50"))
    }

    @Test func aStraightPhotoIsLeftAlone() async throws {
        #expect(await StraightenedPhoto.jpeg(try png(Self.page(tilted: 0))) == nil)
    }

    @Test func aPhotoTurnedBeyondThirtyDegreesIsLeftAlone() async throws {
        #expect(await StraightenedPhoto.jpeg(try png(Self.page(tilted: 45))) == nil)
    }

    @Test func aPhotoWithoutTextIsLeftAlone() async throws {
        #expect(await StraightenedPhoto.jpeg(try png(Self.page(tilted: 8, text: []))) == nil)
    }

    @Test func aFileThatIsNotAnImageIsLeftAlone() async {
        #expect(await StraightenedPhoto.jpeg(Data([1, 2, 3])) == nil)
    }

    @Test func aPhotoRecordedSidewaysIsTurnedUpright() async throws {
        let wide = try #require(Self.page(tilted: 0, text: []).cropping(
            to: CGRect(x: 0, y: 0, width: 800, height: 400)))
        let upright = try #require(await StraightenedPhoto.jpeg(try png(wide, orientation: 6)))
        #expect(try size(upright) == CGSize(width: 400, height: 800))
    }

    @Test func theMedianAngleIsWeightedByLength() {
        #expect(StraightenedPhoto.weightedMedian([]) == 0)
        #expect(StraightenedPhoto.weightedMedian([(90, 1), (4, 10), (5, 10), (-80, 1)]) == 4)
    }

    @Test func onlyPhotosAreFetchedToStraighten() async {
        let straightener = PhotoStraightener(straighten: { $0 + [9] })
        for name in ["h/r/a.jpg", "h/r/a.PNG", "h/r/a.webp"] {
            #expect(await straightener.copy(path: name) { Data([1]) } == Data([1, 9]))
        }
        for name in ["h/r/a.pdf", "h/r/a.docx"] {
            let copy = await straightener.copy(path: name) {
                Issue.record("fetched \(name)")
                return Data()
            }
            #expect(copy == nil)
        }
        struct Offline: Error {}
        #expect(await straightener.copy(path: "h/r/a.jpg") { throw Offline() } == nil)
    }
}
