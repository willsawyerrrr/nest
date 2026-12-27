import CoreGraphics
import CoreImage
import Testing

@testable import ExtractionEval

@Test func perspectiveEnlargesTheCanvasToHoldTheWholePage() throws {
  let canvas = try #require(
    CGContext(
      data: nil, width: 200, height: 300, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
  let page = try #require(canvas.makeImage())
  let outward = [[-0.05, -0.05], [0.05, -0.05], [0.05, 0.05], [-0.05, 0.05]]
  let moved = try Noise.perspective(page, corners: outward, background: .black)
  #expect(moved.width == 220)
  #expect(moved.height == 330)
  let inward = outward.map { $0.map { -$0 } }
  let kept = try Noise.perspective(page, corners: inward, background: .black)
  #expect(kept.width == 200)
  #expect(kept.height == 300)
}
