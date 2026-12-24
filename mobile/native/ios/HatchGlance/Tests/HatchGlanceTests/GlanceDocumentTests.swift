import Foundation
import XCTest

@testable import HatchGlance

/// The shared fixtures (`mobile/native/fixtures/glance`), read in place.
enum Fixtures {
    static let directory = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // HatchGlanceTests
        .deletingLastPathComponent()  // Tests
        .deletingLastPathComponent()  // HatchGlance
        .deletingLastPathComponent()  // ios
        .deletingLastPathComponent()  // native
        .appendingPathComponent("fixtures/glance", isDirectory: true)

    static func data(_ name: String) throws -> Data {
        try Data(contentsOf: directory.appendingPathComponent("\(name).json"))
    }

    static func document(_ name: String) throws -> GlanceDocument {
        try JSONDecoder().decode(GlanceDocument.self, from: data(name))
    }

    static var names: [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? [])
            .filter { $0.hasSuffix(".json") }.map { String($0.dropLast(5)) }.sorted()
    }
}

/// The glance format as an interpreter reads it (`docs/glance.md`): the
/// shared fixtures decode, what a newer platform adds is skipped, families
/// fall back, bindings win over literals and defaults apply.
final class GlanceDocumentTests: XCTestCase {
    func testEveryDocumentFixtureDecodesAndRoundTrips() throws {
        let documents = [
            "widget-small", "widget-every-node", "widget-number-text", "activity-delivery", "forward-unknown",
        ]
        XCTAssertEqual(
            Set(Fixtures.names),
            Set(documents + ["activity-push-start", "activity-push-update", "activity-push-end", "resolved-themes"]),
            "a new fixture needs a test here")
        for name in documents {
            let document = try Fixtures.document(name)
            XCTAssertEqual(document.v, 1, name)
            XCTAssertTrue(document.isSupported, name)
            XCTAssertFalse(document.layouts.isEmpty, name)
            // ActivityKit stores a Live Activity's state by encoding it again.
            let again = try JSONDecoder().decode(GlanceDocument.self, from: JSONEncoder().encode(document))
            XCTAssertEqual(again, document, name)
        }
    }

    func testTheSmallWidgetDecodesAsWritten() throws {
        let document = try Fixtures.document("widget-small")
        XCTAssertEqual(document.route, "/today")
        XCTAssertEqual(document.data, ["glasses": .string("5 of 8"), "goal": .number(0.625)])
        guard case .stack(let root)? = document.layout(.small) else { return XCTFail("small is a stack") }
        XCTAssertEqual(root.axis, .v)
        XCTAssertEqual(root.resolvedPadding, .md)
        XCTAssertEqual(root.children.count, 4)
        guard case .stack(let header) = root.children[0], case .image(let icon) = header.children[0] else {
            return XCTFail("the header holds the icon")
        }
        XCTAssertEqual(icon, GlanceImage(icon: "droplet", size: .sm, color: .blue))
        XCTAssertEqual(root.children[2], .spacer(GlanceSpacer()))
        guard case .progress(let progress) = root.children[3] else { return XCTFail("progress last") }
        XCTAssertEqual(document.fraction(of: progress), 0.625)
    }

    func testUnknownTypesFieldsIconsAndFamiliesAreSkipped() throws {
        let document = try Fixtures.document("forward-unknown")
        XCTAssertEqual(Array(document.layouts.keys), ["small"], "the unknown family is dropped")
        guard case .stack(let root)? = document.layout(.small) else { return XCTFail("small is a stack") }
        XCTAssertEqual(
            root.children,
            [.unknown(type: "map"), .text(GlanceText(text: "Still shown")), .unknown(type: "image")])
        XCTAssertEqual(document.data, ["x": .number(1)])
        XCTAssertNil(document.route)
    }

    func testUnknownValuesAndWrongTypesTakeTheDefaults() throws {
        let json = """
            {"v": 1, "layouts": {"small": {"type": "stack", "axis": "v", "spacing": "huge", "children": [
              {"type": "text", "text": "a", "style": "jumbo", "weight": 7, "color": "chartreuse", "lines": 9,
               "align": "justify"},
              {"type": "button", "label": "Go", "action": "go", "icon": "rocket-ship"},
              {"type": "button", "label": "No action"},
              {"type": "stack", "axis": "grid", "children": []},
              {"type": "progress", "value": "0.5"},
              "not a node", 3
            ]}}, "data": {"ok": "yes", "list": [1, 2], "nested": {"a": 1}, "nothing": null}}
            """
        let document = try JSONDecoder().decode(GlanceDocument.self, from: Data(json.utf8))
        guard case .stack(let root)? = document.layout(.small) else { return XCTFail("small is a stack") }
        XCTAssertEqual(root.resolvedSpacing, .sm)
        guard case .text(let text) = root.children[0] else { return XCTFail("text first") }
        XCTAssertEqual(text.resolvedStyle, .body)
        XCTAssertEqual(text.resolvedWeight, .regular)
        XCTAssertEqual(text.resolvedColor, .foreground)
        XCTAssertEqual(text.resolvedLines, 4)
        XCTAssertEqual(text.resolvedAlign, .start)
        XCTAssertEqual(root.children[1], .button(GlanceButton(label: "Go", action: "go")))
        XCTAssertEqual(root.children[2], .unknown(type: "button"))
        XCTAssertEqual(root.children[3], .unknown(type: "stack"))
        XCTAssertEqual(root.children[4], .progress(GlanceProgress()))
        XCTAssertEqual(root.children[5], .unknown(type: ""))
        XCTAssertEqual(root.children[6], .unknown(type: ""))
        XCTAssertEqual(document.data, ["ok": .string("yes"), "nothing": .null])
    }

    func testAnAbsentVersionDataAndRouteReadAsDefaultsAndANewerVersionIsNotDrawn() throws {
        let bare = try JSONDecoder().decode(
            GlanceDocument.self, from: Data(#"{"layouts": {"lock": {"type": "spacer"}}}"#.utf8))
        XCTAssertEqual(bare, GlanceDocument(layouts: ["lock": .spacer(GlanceSpacer())]))
        let newer = try JSONDecoder().decode(GlanceDocument.self, from: Data(#"{"v": 2, "layouts": {}}"#.utf8))
        XCTAssertFalse(newer.isSupported)
    }

    /// A filled button's label reads at 4.5:1 or better on every theme color, and on any color.
    func testAButtonLabelReadsOnItsColor() {
        for dark in [false, true] {
            let theme = GlanceTheme.builtIn(dark: dark)
            for name in GlanceColor.allCases {
                let fill = theme.color(name)
                XCTAssertGreaterThanOrEqual(fill.label.contrast(with: fill), 4.5, "\(name) (dark: \(dark))")
            }
        }
        for step in 0...255 {
            let value = Double(step) / 255
            for fill in [
                GlanceRGBA(red: value, green: value, blue: value), GlanceRGBA(red: value, green: 0.5, blue: 0),
                GlanceRGBA(red: 0, green: value, blue: 1 - value),
            ] {
                XCTAssertGreaterThanOrEqual(fill.label.contrast(with: fill), 4.5)
            }
        }
    }

    func testDefaults() {
        XCTAssertEqual(GlanceStack(axis: .h).resolvedAlign, .start)
        XCTAssertEqual(GlanceStack(axis: .z).resolvedAlign, .center)
        XCTAssertEqual(GlanceStack(axis: .v).resolvedSpacing.points, 4)
        XCTAssertEqual(GlanceStack(axis: .v).resolvedPadding.points, 0)
        XCTAssertEqual(GlanceImage(icon: "check").resolvedSize.points, 20)
        XCTAssertEqual(GlanceImage(icon: "check").resolvedColor, .foreground)
        XCTAssertEqual(GlanceProgress().resolvedColor, .primary)
        XCTAssertEqual(GlanceGauge().resolvedColor, .primary)
        XCTAssertEqual(GlanceButton(label: "a", action: "b").resolvedColor, .primary)
        XCTAssertEqual(GlanceText().resolvedLines, 2)
        XCTAssertEqual(GlanceText(lines: 0).resolvedLines, 1)
    }

    // MARK: - Families

    func testAWidgetDrawsItsFamilyOrTheFirstWidgetFamilyTheDocumentHas() throws {
        let everyNode = try Fixtures.document("widget-every-node")
        XCTAssertEqual(everyNode.widgetLayout(for: .medium)?.family, .medium)
        XCTAssertEqual(everyNode.widgetLayout(for: .large)?.family, .large)
        XCTAssertEqual(everyNode.widgetLayout(for: .small)?.family, .medium)
        let small = try Fixtures.document("widget-small")
        for family in GlanceFamily.widgetFamilies { XCTAssertEqual(small.widgetLayout(for: family)?.family, .small) }
        XCTAssertNil(small.widgetLayout(for: .lock))
        XCTAssertNil(try Fixtures.document("activity-delivery").widgetLayout(for: .small))
    }

    func testALiveActivityDrawsLockExpandedOrLockAndTheIslandFamiliesOrNothing() throws {
        let full = try Fixtures.document("activity-delivery")
        let expected: [GlanceActivityPresentation: GlanceFamily] = [
            .lockScreen: .lock, .banner: .lock, .expanded: .expanded, .compactLeading: .compactLeading,
            .compactTrailing: .compactTrailing, .minimal: .minimal,
        ]
        for (presentation, family) in expected {
            XCTAssertEqual(full.activityLayout(for: presentation)?.family, family, presentation.rawValue)
        }
        let lockOnly = GlanceDocument(layouts: ["lock": .spacer(GlanceSpacer())])
        XCTAssertEqual(lockOnly.activityLayout(for: .expanded)?.family, .lock)
        XCTAssertEqual(lockOnly.activityLayout(for: .banner)?.family, .lock)
        XCTAssertNil(lockOnly.activityLayout(for: .compactLeading))
        XCTAssertNil(lockOnly.activityLayout(for: .compactTrailing))
        XCTAssertNil(lockOnly.activityLayout(for: .minimal))
        XCTAssertEqual(lockOnly.drawnLayout(for: .expanded)?.family, .lock)
        XCTAssertNil(lockOnly.drawnLayout(for: .minimal))
        XCTAssertNil(lockOnly.drawnLayout(for: .small))
    }

    // MARK: - Binding

    func testABoundValueWinsWhenItIsNotNull() throws {
        let document = GlanceDocument(
            layouts: [:],
            data: [
                "s": .string("hi"), "int": .number(42), "negative": .number(-3), "fraction": .number(42.5),
                "yes": .bool(true), "no": .bool(false), "none": .null, "big": .number(1e15),
            ])
        func text(_ bind: String?, _ literal: String? = "lit") -> String {
            document.text(of: GlanceText(text: literal, bind: bind))
        }
        XCTAssertEqual(text("s"), "hi")
        XCTAssertEqual(text("int"), "42")
        XCTAssertEqual(text("negative"), "-3")
        XCTAssertEqual(text("fraction"), "42.5")
        XCTAssertEqual(text("big"), "1000000000000000")
        XCTAssertEqual(text("yes"), "true")
        XCTAssertEqual(text("no"), "false")
        XCTAssertEqual(text("none"), "lit")
        XCTAssertEqual(text("missing"), "lit")
        XCTAssertEqual(text(nil), "lit")
        XCTAssertEqual(text("missing", nil), "")
        let fixture = try Fixtures.document("widget-every-node")
        guard case .text(let large)? = fixture.layout(.large) else { return XCTFail("large is a text") }
        XCTAssertEqual(fixture.text(of: large), "Fallback text")
    }

    func testNumbersShowAsJavaScriptShowsThem() throws {
        // Each text node's own text is what JS `String()` makes of its bound number.
        let document = try Fixtures.document("widget-number-text")
        guard case .stack(let stack)? = document.layout(.small) else { return XCTFail("small is a stack") }
        XCTAssertEqual(stack.children.count, document.data.count)
        for child in stack.children {
            guard case .text(let text) = child else { return XCTFail("a text") }
            XCTAssertEqual(document.text(of: text), text.text, text.bind ?? "")
        }
        XCTAssertEqual(GlanceValue.number(-0.0).text, "0")
    }

    func testProgressAndGaugeReadANumberAndClamp() {
        let document = GlanceDocument(
            layouts: [:],
            data: ["half": .number(0.5), "over": .number(3), "under": .number(-1), "word": .string("0.7"),
                   "load": .number(42.5), "none": .null])
        XCTAssertEqual(document.fraction(of: GlanceProgress(bind: "half")), 0.5)
        XCTAssertEqual(document.fraction(of: GlanceProgress(bind: "over")), 1)
        XCTAssertEqual(document.fraction(of: GlanceProgress(bind: "under")), 0)
        XCTAssertEqual(document.fraction(of: GlanceProgress(value: 0.25, bind: "word")), 0.25)
        XCTAssertEqual(document.fraction(of: GlanceProgress(value: 0.25, bind: "none")), 0.25)
        XCTAssertEqual(document.fraction(of: GlanceProgress(value: 7)), 1)
        XCTAssertEqual(document.fraction(of: GlanceProgress()), 0)
        XCTAssertEqual(document.fraction(of: GlanceGauge(bind: "load", min: 0, max: 100)), 0.425, accuracy: 1e-12)
        XCTAssertEqual(document.fraction(of: GlanceGauge(value: 15, min: 10, max: 20)), 0.5)
        XCTAssertEqual(document.fraction(of: GlanceGauge(value: 25, min: 10, max: 20)), 1)
        XCTAssertEqual(document.fraction(of: GlanceGauge(value: 5, min: 10, max: 20)), 0)
        XCTAssertEqual(document.fraction(of: GlanceGauge(bind: "half")), 0.5)
        XCTAssertEqual(document.fraction(of: GlanceGauge(value: 1, min: 5, max: 5)), 0, "an empty range")
        XCTAssertEqual(document.fraction(of: GlanceGauge(value: 1, min: 5, max: 2)), 0, "a reversed range")
    }

    func testValuesKeepTheirJSONType() throws {
        let decoded = try JSONDecoder().decode(
            [String: GlanceValue].self, from: Data(#"{"a": 1, "b": true, "c": "1", "d": null, "e": 0.5, "f": 0}"#.utf8))
        XCTAssertEqual(
            decoded, ["a": .number(1), "b": .bool(true), "c": .string("1"), "d": .null, "e": .number(0.5), "f": .number(0)])
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(["a": GlanceValue.number(1)]))
        XCTAssertEqual((encoded as? [String: Any])?["a"] as? Int, 1)
    }

    // MARK: - Live Activity pushes

    func testThePlatformsLiveActivityPushesDecode() throws {
        struct Push: Decodable {
            struct APS: Decodable {
                let event: String
                let timestamp: Int
                let contentState: GlanceDocument
                let attributesType: String?
                let attributes: HatchGlanceAttributes?

                enum CodingKeys: String, CodingKey {
                    case event, timestamp
                    case contentState = "content-state"
                    case attributesType = "attributes-type"
                    case attributes
                }
            }
            let aps: APS
        }
        let start = try JSONDecoder().decode(Push.self, from: Fixtures.data("activity-push-start")).aps
        XCTAssertEqual(start.event, "start")
        XCTAssertEqual(start.attributesType, "HatchGlanceAttributes")
        XCTAssertEqual(start.attributesType, String(describing: HatchGlanceAttributes.self))
        XCTAssertEqual(
            start.attributes,
            HatchGlanceAttributes(appId: "01JDELIVERYAPP0000000000AB", activityId: "01JDELIVERYACT0000000000CD"))
        XCTAssertEqual(start.contentState, try Fixtures.document("activity-delivery"))

        let update = try JSONDecoder().decode(Push.self, from: Fixtures.data("activity-push-update")).aps
        XCTAssertEqual(update.event, "update")
        XCTAssertNil(update.attributes)
        XCTAssertEqual(update.contentState.data["eta"], .string("3 min"))

        let end = try JSONDecoder().decode(Push.self, from: Fixtures.data("activity-push-end")).aps
        XCTAssertEqual(end.event, "end")
        XCTAssertEqual(end.contentState.data["progress"], .number(1))
        guard case .gauge(let minimal)? = end.contentState.layout(.minimal) else { return XCTFail("minimal gauge") }
        XCTAssertEqual(end.contentState.fraction(of: minimal), 1)
    }

    // MARK: - Theme

    func testTheBuiltInThemesCoverEveryColorAndAUserThemeOverridesThem() {
        for dark in [false, true] {
            let theme = GlanceTheme.builtIn(dark: dark)
            XCTAssertEqual(Set(theme.colors.keys), Set(GlanceColor.allCases), "dark: \(dark)")
        }
        XCTAssertEqual(
            GlanceTheme.builtIn(dark: false).color(.primary),
            GlanceRGBA(red: 0x35 / 255, green: 0x44 / 255, blue: 0xA7 / 255))
        let user = GlanceThemes(colors: [
            "dark": ["primary": "#FF0000", "teal": "#00FF00FF", "sparkle": "#FFFFFF", "muted": "nope"]
        ])
        XCTAssertEqual(user.dark.color(.primary), GlanceRGBA(red: 1, green: 0, blue: 0))
        XCTAssertEqual(user.dark.color(.teal), GlanceRGBA(red: 0, green: 1, blue: 0))
        XCTAssertEqual(user.dark.color(.muted), GlanceTheme.builtIn(dark: true).color(.muted))
        XCTAssertEqual(user.light, GlanceTheme.builtIn(dark: false))
        XCTAssertEqual(GlanceRGBA(hex: "#0f0"), GlanceRGBA(red: 0, green: 1, blue: 0))
        XCTAssertNil(GlanceRGBA(hex: "#12345"))
        XCTAssertNil(GlanceRGBA(hex: "#GGGGGG"))
    }

    func testATranslucentThemeColorKeepsTheBuiltInOne() {
        // Invisible or faded text otherwise: theme colors are opaque.
        let user = GlanceThemes(colors: ["light": ["foreground": "#FFFFFF00", "primary": "#3F51C7FE"]])
        XCTAssertEqual(user.light, GlanceTheme.builtIn(dark: false))
        XCTAssertEqual(GlanceRGBA(hex: "#FFFFFF00")?.alpha, 0)
    }
}
