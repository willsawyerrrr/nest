import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

/// Makes the copy of a stored photo that the server reads: upright, with the page
/// flattened or turned so its text runs level. The stored file is never changed.
struct PhotoStraightener: Sendable {
    var straighten: @Sendable (Data) async -> Data? = { await StraightenedPhoto.jpeg($0) }

    /// The straightened JPEG of the photo at `path`, or nil when the stored file should be
    /// read as it is: it is not a photo, could not be fetched, or needs no straightening.
    func copy(path: String, download: @Sendable () async throws -> Data) async -> Data? {
        guard UploadRules.isPhoto(path), let data = try? await download() else { return nil }
        return await straighten(data)
    }
}

/// Straightens a photographed document with Vision and Core Image.
enum StraightenedPhoto {
    /// The long edge, in pixels, of the copy sent to the server.
    private static let copyEdge = 2400

    /// The long edge, in pixels, of a photo recognised on this device.
    private static let recognitionEdge = 4096

    /// A page must be found at least this confidently, and cover at least this share of the
    /// photo, for its perspective to be flattened.
    private static let minimumPageConfidence: Float = 0.7
    private static let minimumPageArea = 0.4

    /// The text angles, in degrees, that are corrected: level enough below, and above, more
    /// likely a misreading than a tilt.
    private static let correctedAngles = 0.2..<30

    /// The share of the characters read before a correction that must be read after it.
    private static let minimumTextKept = 0.9

    /// The shortest string whose angle is trusted.
    private static let minimumAngledText = 5

    private static let context = CIContext()

    /// What recognition makes of a photo.
    private struct TextReading {
        var characters: Int
        /// The median text angle weighted by length, in degrees anticlockwise.
        var angle: Double

        func keeps(_ before: TextReading) -> Bool {
            Double(characters) >= minimumTextKept * Double(before.characters)
        }
    }

    /// The photo in `data` straightened, as a JPEG, off the calling actor; nil when it is
    /// already straight, holds no text or cannot be read.
    static func jpeg(_ data: Data) async -> Data? {
        await Task.detached(priority: .userInitiated) {
            guard let photo = open(data, edge: copyEdge),
                photo.turned || photo.image !== photo.source
            else { return nil }
            return encode(photo.image)
        }.value
    }

    /// The photo in `data` straightened for recognition, or nil when it cannot be opened.
    static func image(_ data: Data) -> CGImage? {
        open(data, edge: recognitionEdge)?.image
    }

    /// Opens `data` upright, its long edge at most `edge` pixels, and straightens it;
    /// a photo Vision fails on stays as opened. `turned` says whether its recorded
    /// orientation was anything but upright.
    private static func open(_ data: Data, edge: Int) -> (
        source: CGImage, image: CGImage, turned: Bool
    )? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: edge,
        ]
        guard let file = CGImageSourceCreateWithData(data as CFData, nil),
            let source = CGImageSourceCreateThumbnailAtIndex(file, 0, options as CFDictionary)
        else { return nil }
        let properties = CGImageSourceCopyPropertiesAtIndex(file, 0, nil) as? [CFString: Any]
        let orientation = properties?[kCGImagePropertyOrientation] as? UInt32 ?? 1
        return (source, (try? straighten(source)) ?? source, orientation != 1)
    }

    /// Flattens the page's perspective, then levels the text, undoing either step when it
    /// loses text. No page is flattened where Vision cannot look for one.
    static func straighten(_ source: CGImage) throws -> CGImage {
        var image = source
        var reading = try read(source)
        guard reading.characters > 0 else { return source }
        if let flat = try? flatten(source) {
            let after = try read(flat)
            if after.keeps(reading) { (image, reading) = (flat, after) }
        }
        if correctedAngles.contains(abs(reading.angle)), let level = turn(image, by: -reading.angle),
            try read(level).keeps(reading)
        {
            image = level
        }
        return image
    }

    private static func read(_ image: CGImage) throws -> TextReading {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        try VNImageRequestHandler(cgImage: image).perform([request])
        let (width, height) = (Double(image.width), Double(image.height))
        var characters = 0
        var angles: [(degrees: Double, length: Double)] = []
        for line in request.results ?? [] {
            let count = line.topCandidates(1).first?.string.count ?? 0
            characters += count
            guard count >= minimumAngledText else { continue }
            let dx = (line.topRight.x - line.topLeft.x) * width
            let dy = (line.topRight.y - line.topLeft.y) * height
            angles.append((atan2(dy, dx) * 180 / .pi, hypot(dx, dy)))
        }
        return TextReading(characters: characters, angle: weightedMedian(angles))
    }

    /// The angle half the total length lies at or below; zero for none.
    static func weightedMedian(_ angles: [(degrees: Double, length: Double)]) -> Double {
        let half = angles.reduce(0) { $0 + $1.length } / 2
        var passed = 0.0
        for angle in angles.sorted(by: { $0.degrees < $1.degrees }) {
            passed += angle.length
            if passed >= half { return angle.degrees }
        }
        return 0
    }

    /// The page alone, seen square on, or nil when no page is found clearly enough.
    private static func flatten(_ image: CGImage) throws -> CGImage? {
        let request = VNDetectDocumentSegmentationRequest()
        try VNImageRequestHandler(cgImage: image).perform([request])
        guard let page = request.results?.first, page.confidence > minimumPageConfidence else {
            return nil
        }
        let (width, height) = (Double(image.width), Double(image.height))
        let corners = [page.topLeft, page.topRight, page.bottomRight, page.bottomLeft]
            .map { CGPoint(x: $0.x * width, y: $0.y * height) }
        let doubledArea = zip(corners, corners.dropFirst() + corners.prefix(1))
            .reduce(0) { $0 + $1.0.x * $1.1.y - $1.1.x * $1.0.y }
        guard abs(doubledArea) / 2 > minimumPageArea * width * height else { return nil }
        let filter = CIFilter.perspectiveCorrection()
        filter.inputImage = CIImage(cgImage: image)
        filter.topLeft = corners[0]
        filter.topRight = corners[1]
        filter.bottomRight = corners[2]
        filter.bottomLeft = corners[3]
        guard let output = filter.outputImage else { return nil }
        return context.createCGImage(output, from: output.extent.integral)
    }

    /// `image` turned anticlockwise by `degrees` on white, with nothing cropped.
    private static func turn(_ image: CGImage, by degrees: Double) -> CGImage? {
        let turned = CIImage(cgImage: image)
            .transformed(by: CGAffineTransform(rotationAngle: degrees * .pi / 180))
        let extent = turned.extent.integral
        return context.createCGImage(
            turned.composited(over: CIImage(color: .white).cropped(to: extent)), from: extent)
    }

    private static func encode(_ image: CGImage) -> Data? {
        let output = NSMutableData()
        guard
            let destination = CGImageDestinationCreateWithData(
                output, UTType.jpeg.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(
            destination, image, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? output as Data : nil
    }
}
