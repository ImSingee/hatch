import Foundation
import XCTest

@testable import HatchAppCore

final class WidgetSurfaceTests: XCTestCase {
    private let account = URL(fileURLWithPath: "/tmp/account")
    private let cache = URL(fileURLWithPath: "/tmp/cache")

    /// A widget engine starts with its surface and units, may post the
    /// widget calls, and keeps `Storage` per placement: two engines never
    /// write one NSH storage directory. Its heap is a third of an App's: a
    /// Desk runs up to 12 widgets.
    func testAWidgetEngineRunsItsSurfaceWithStorageOfItsOwn() throws {
        let widget = try XCTUnwrap(WidgetSurface(widgetId: "counter", placementId: "p_1-A", width: 4, height: 3))
        let setup = EngineSetup(
            platform: "ios", route: "", packageBuild: 7, appId: "app1", accountDirectory: account, cacheRoot: cache,
            widget: widget)
        XCTAssertEqual(setup.params["surface"], "widget:counter")
        XCTAssertEqual(setup.params["units"], ["w": 4, "h": 3] as [String: Int])
        XCTAssertEqual(setup.storageDirectory.path, "/tmp/account/widget-storage/app1/p_1-A")
        let host = try JSONSerialization.jsonObject(with: Data(setup.grant.utf8)) as! [String: [String]]
        XCTAssertEqual(host["host"], HostCalls.names + HostCalls.widgetNames)
        XCTAssertEqual(setup.heapMegabytes, 32)

        let app = EngineSetup(
            platform: "ios", route: "", packageBuild: 7, appId: "app1", accountDirectory: account, cacheRoot: cache)
        XCTAssertEqual(app.params["platform"], "ios")
        XCTAssertEqual(app.params["packageBuild"], 7)
        XCTAssertNil(app.params["surface"])
        XCTAssertEqual(app.storageDirectory.path, "/tmp/account/storage/app1")
        XCTAssertEqual(app.grant, HostCalls.grant())
        XCTAssertEqual(app.heapMegabytes, 96)
    }

    /// The App and its widgets start with the theme the host has: `@hatch/ui`
    /// draws its first frame before `hatch.theme.get` answers. Without one,
    /// or one that does not read, the App has its built-in theme.
    func testAnEngineStartsWithTheThemeItsFirstFrameDrawsIn() {
        func setup(_ theme: String?, widget: WidgetSurface? = nil) -> EngineSetup {
            EngineSetup(
                platform: "ios", route: "", packageBuild: 7, appId: "app1", accountDirectory: account,
                cacheRoot: cache, widget: widget, themeJSON: theme)
        }
        let theme = ##"{"cssVars":{"light":{"background":"#1B2A27"}}}"##
        for widget in [nil, WidgetSurface(widgetId: "counter", placementId: "p1", width: 4, height: 3)] {
            XCTAssertEqual(
                setup(theme, widget: widget).params["theme"],
                ["cssVars": ["light": ["background": "#1B2A27"]]] as NSDictionary)
        }
        for none in [nil, "", "null", "{"] { XCTAssertNil(setup(none).params["theme"], none ?? "nil") }
    }

    /// The placement names a directory: anything but a plain name, or units
    /// off the grid, runs nothing.
    func testRefusesPlacementsThatAreNotPlainNames() {
        for placement in ["", "..", "a/b", "a.b", "%2e", String(repeating: "a", count: 192)] {
            XCTAssertNil(WidgetSurface(widgetId: "w", placementId: placement, width: 1, height: 1), placement)
        }
        XCTAssertNil(WidgetSurface(widgetId: "w/x", placementId: "p", width: 1, height: 1))
        // The longest ids the Desk sends run.
        let long = String(repeating: "a", count: 191)
        XCTAssertNotNil(WidgetSurface(widgetId: long, placementId: long, width: 1, height: 1))
        XCTAssertNil(WidgetSurface(widgetId: "w", placementId: "p", width: 13, height: 1))
        XCTAssertNil(WidgetSurface(widgetId: "w", placementId: "p", width: 1, height: 0))
    }
}
