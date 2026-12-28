#if canImport(SwiftUI) && canImport(CoreGraphics) && canImport(ImageIO)
    import CoreGraphics
    import Foundation
    import HatchGlance
    import ImageIO
    import SwiftUI
    import XCTest

    @testable import HatchGlanceUI

    /// Every fixture layout draws in every family, light and dark: an image of
    /// the family's size with something on it, and nothing where the
    /// document has no layout for the family. Set `GLANCE_RENDER_DIR` to keep
    /// the images as PNGs for a look.
    @MainActor
    final class GlanceRenderTests: XCTestCase {
        /// Points of each family, roughly an iPhone's.
        static let sizes: [GlanceFamily: CGSize] = [
            .small: CGSize(width: 170, height: 170), .medium: CGSize(width: 364, height: 170),
            .large: CGSize(width: 364, height: 382), .lock: CGSize(width: 364, height: 160),
            .expanded: CGSize(width: 364, height: 84), .compactLeading: CGSize(width: 44, height: 36),
            .compactTrailing: CGSize(width: 64, height: 36), .minimal: CGSize(width: 36, height: 36),
        ]

        static let fixtures = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("fixtures/glance", isDirectory: true)

        private func document(_ name: String) throws -> GlanceDocument {
            try JSONDecoder().decode(
                GlanceDocument.self, from: Data(contentsOf: Self.fixtures.appendingPathComponent("\(name).json")))
        }

        private struct Pixel: Equatable {
            let r: UInt8, g: UInt8, b: UInt8, a: UInt8
            func near(_ other: Pixel) -> Bool {
                abs(Int(r) - Int(other.r)) <= 2 && abs(Int(g) - Int(other.g)) <= 2 && abs(Int(b) - Int(other.b)) <= 2
                    && abs(Int(a) - Int(other.a)) <= 2
            }
        }

        private func pixels(_ image: CGImage) -> [Pixel] {
            let width = image.width
            let height = image.height
            var bytes = [UInt8](repeating: 0, count: width * height * 4)
            bytes.withUnsafeMutableBytes { buffer in
                let context = CGContext(
                    data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                    space: CGColorSpace(name: CGColorSpace.sRGB)!,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
                context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            }
            return stride(from: 0, to: bytes.count, by: 4).map {
                Pixel(r: bytes[$0], g: bytes[$0 + 1], b: bytes[$0 + 2], a: bytes[$0 + 3])
            }
        }

        private func render(_ document: GlanceDocument, _ family: GlanceFamily, dark: Bool) throws -> CGImage {
            let size = try XCTUnwrap(Self.sizes[family])
            let view = GlanceView(
                document: document, family: family, appId: "app1",
                source: family.isWidget ? .widget(id: "w") : .activity(id: "a")
            )
            .frame(width: size.width, height: size.height)
            .background(dark ? Color.black : Color.white)
            .environment(\.colorScheme, dark ? .dark : .light)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 1
            return try XCTUnwrap(renderer.cgImage, "\(family) rendered")
        }

        private func keep(_ image: CGImage, _ name: String) {
            guard let directory = ProcessInfo.processInfo.environment["GLANCE_RENDER_DIR"] else { return }
            let url = URL(fileURLWithPath: directory).appendingPathComponent("\(name).png") as CFURL
            guard let destination = CGImageDestinationCreateWithURL(url, "public.png" as CFString, 1, nil) else { return }
            CGImageDestinationAddImage(destination, image, nil)
            CGImageDestinationFinalize(destination)
        }

        func testEveryFixtureDrawsInEveryFamilyLightAndDark() throws {
            for name in ["widget-small", "widget-every-node", "activity-delivery", "forward-unknown"] {
                let document = try document(name)
                for family in GlanceFamily.allCases {
                    for dark in [false, true] {
                        let label = "\(name)-\(family.rawValue)-\(dark ? "dark" : "light")"
                        let image = try render(document, family, dark: dark)
                        let size = try XCTUnwrap(Self.sizes[family])
                        XCTAssertEqual(image.width, Int(size.width), label)
                        XCTAssertEqual(image.height, Int(size.height), label)
                        let drawn = pixels(image)
                        let background = dark ? Pixel(r: 0, g: 0, b: 0, a: 255) : Pixel(r: 255, g: 255, b: 255, a: 255)
                        let marked = drawn.contains { !$0.near(background) }
                        if document.drawnLayout(for: family) != nil {
                            XCTAssertTrue(marked, "\(label) draws something")
                            keep(image, label)
                        } else {
                            XCTAssertFalse(marked, "\(label) has no layout and draws nothing")
                        }
                    }
                }
            }
        }

        func testANewerVersionDrawsNothing() throws {
            var document = try document("widget-small")
            document.v = GlanceDocument.supportedVersion + 1
            let image = try render(document, .small, dark: false)
            XCTAssertFalse(pixels(image).contains { !$0.near(Pixel(r: 255, g: 255, b: 255, a: 255)) })
        }

        #if canImport(WidgetKit)
            /// The Tinted and Clear Home Screens keep only the opacity of what
            /// a widget draws, and give it one color.
            func testAButtonsLabelReadsByItsOpacityAlone() throws {
                let document = try JSONDecoder().decode(
                    GlanceDocument.self,
                    from: Data(
                        #"{"v":1,"layouts":{"small":{"type":"button","label":"WWWWWW","action":"add"}}}"#.utf8))
                let view = GlanceView(document: document, family: .small, appId: "app1", source: .widget(id: "w"))
                    .frame(width: 170, height: 170)
                    .environment(\.widgetRenderingMode, .accented)
                let renderer = ImageRenderer(content: view)
                renderer.scale = 2
                let image = try XCTUnwrap(renderer.cgImage)
                keep(image, "button-accented")
                let drawn = pixels(image)
                let label = drawn.filter { $0.a > 220 }.count
                let capsule = drawn.filter { (20...110).contains($0.a) }.count
                XCTAssertGreaterThan(label, 200)
                XCTAssertGreaterThan(capsule, label, "the capsule is see-through behind the label")
            }
        #endif

        /// Where the user hides widgets on a locked device, two states of
        /// one widget look the same.
        func testAHiddenWidgetTellsNothing() throws {
            func draw(_ value: Double, _ icon: String, _ color: String, hidden: Bool) throws -> [Pixel] {
                let node = """
                    {"type":"stack","axis":"v","children":[
                    {"type":"image","icon":"\(icon)","color":"\(color)"},
                    {"type":"progress","value":\(value),"label":"\(value)","color":"\(color)"},
                    {"type":"gauge","value":\(value),"label":"\(value)","color":"\(color)"},
                    {"type":"button","label":"\(icon)","action":"a","color":"\(color)"}]}
                    """
                let document = try JSONDecoder().decode(
                    GlanceDocument.self, from: Data(#"{"v":1,"layouts":{"small":\#(node)}}"#.utf8))
                let view = GlanceView(document: document, family: .small, appId: "app1", source: .widget(id: "w"))
                    .glancePrivate { Text("Hidden") }
                    .frame(width: 170, height: 170)
                    .environment(\.redactionReasons, hidden ? .privacy : [])
                let image = try XCTUnwrap(ImageRenderer(content: view).cgImage)
                keep(image, "private-\(icon)-\(hidden ? "hidden" : "shown")")
                return pixels(image)
            }
            XCTAssertNotEqual(
                try draw(0.2, "droplet", "blue", hidden: false), try draw(0.9, "check", "red", hidden: false))
            let hidden = try draw(0.2, "droplet", "blue", hidden: true)
            XCTAssertEqual(hidden, try draw(0.9, "check", "red", hidden: true))
            XCTAssertTrue(hidden.contains { $0.a > 0 }, "the note")
        }

        func testAnIconDrawsItsOutline() throws {
            let view = GlanceIconView(icon: "circle-check", size: 28).foregroundStyle(Color.black)
                .frame(width: 28, height: 28).background(Color.white)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 1
            let drawn = pixels(try XCTUnwrap(renderer.cgImage))
            // A stroked ring: its middle (the check aside) and corners stay empty, the ring is inked.
            let white = Pixel(r: 255, g: 255, b: 255, a: 255)
            XCTAssertTrue(drawn[0].near(white), "corner")
            XCTAssertFalse(drawn[14 * 28 + 2].near(white), "left of the ring")
            XCTAssertGreaterThan(drawn.filter { !$0.near(white) }.count, 28 * 2)
        }
    }
#endif
