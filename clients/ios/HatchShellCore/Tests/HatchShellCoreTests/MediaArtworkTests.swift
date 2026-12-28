import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import XCTest

@testable import HatchShellCore

/// A small file may hold a picture that fills the memory.
final class MediaArtworkTests: XCTestCase {
    func testAPictureIsMadeSmallAndOneTooLargeIsLeftOut() throws {
        let small = try XCTUnwrap(MediaArtwork.thumbnail(png(3000, 1500)))
        XCTAssertEqual([small.width, small.height], [1024, 512])
        let asItIs = try XCTUnwrap(MediaArtwork.thumbnail(png(300, 200)))
        XCTAssertEqual([asItIs.width, asItIs.height], [300, 200])
        XCTAssertNil(MediaArtwork.thumbnail(png(8000, 8000)))
        XCTAssertNil(MediaArtwork.thumbnail(Data([1, 2, 3])))
    }

    private func png(_ width: Int, _ height: Int) -> Data {
        let context = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)!
        let data = NSMutableData()
        let file = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(file, context.makeImage()!, nil)
        CGImageDestinationFinalize(file)
        return data as Data
    }
}
