import Foundation
import XCTest

@testable import HatchGlance

/// What the shells derive on the device: the user's glance colors and the
/// Lock Screen summary of a widget.
final class GlanceShellTests: XCTestCase {
    private struct Resolved: Decodable {
        struct Ramp: Decodable { let shades: [String] }
        let appearance: String
        let colors: [String: String]
        let ramps: [String: Ramp]
        let glance: [String: String]
    }

    func testTheUsersColorsAreThePlatformsOwn() throws {
        let themes = try JSONDecoder().decode([Resolved].self, from: Fixtures.data("../glance-themes/resolved-themes"))
        XCTAssertEqual(themes.count, 3)
        for resolved in themes {
            let ramps = resolved.ramps.mapValues(\.shades)
            let theme = try XCTUnwrap(
                GlanceUserTheme(colors: resolved.colors, ramps: ramps, isDark: resolved.appearance == "dark"))
            XCTAssertEqual(theme.colors, resolved.glance)
            XCTAssertEqual(theme.surface, resolved.colors["background"])
            // Never a built-in color on the user's surface.
            XCTAssertNil(GlanceUserTheme(colors: resolved.colors, ramps: ramps.filter { $0.key != "teal" }, isDark: false))
            XCTAssertNil(GlanceUserTheme(colors: [:], ramps: ramps, isDark: false))
        }
    }

    func testAWidgetIsSummedUpForTheLockScreen() throws {
        let summary = try XCTUnwrap(GlanceSummary(Fixtures.document("widget-small")))
        XCTAssertTrue(summary.texts.contains("5 of 8"))
        XCTAssertEqual(summary.fraction, 0.625)
        XCTAssertFalse(summary.line.isEmpty)
        func document(_ json: String) throws -> GlanceDocument {
            try JSONDecoder().decode(GlanceDocument.self, from: Data(json.utf8))
        }
        XCTAssertNil(
            GlanceSummary(try document(#"{"v":1,"layouts":{"small":{"type":"button","label":"Add","action":"add"}}}"#)),
            "buttons do not run there")
        XCTAssertEqual(
            GlanceSummary(try document(#"{"v":1,"layouts":{"small":{"type":"gauge","value":0.4}}}"#))?.line, "40%")
    }
}
