import NativeShell
import UIKit
import XCTest

/// Where the platform UI's pages (`@hatch/ui`'s `NavStack` and `Page`) are
/// from their first layout on, on the real navigation controller: NSH's
/// headless tests have none, and never give a page the insets UIKit does.
@MainActor
final class FirstFrameTests: XCTestCase {
    /// A page that does not know the status bar's height yet is drawn under
    /// it, and moves once it does: its content changes its height. The same
    /// when a strip over the status bar comes, and when it goes.
    func testPagesKeepTheirPlaceFromTheFirstLayout() async throws {
        let bundle = Bundle(for: Self.self)
        let file = try XCTUnwrap(bundle.url(forResource: "first-frame", withExtension: "nshpkg", subdirectory: "TestFixtures"))
        let root = try XCTUnwrap(bundle.url(forResource: "root", withExtension: "pub", subdirectory: "TestFixtures"))
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let trust = try NshTrust(stateDirectory: directory)
        try trust.addRoot(String(contentsOf: root, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines))
        let package = try await trust.openPackage(at: file)

        let app = NshAppView()
        var failure: String?
        app.onError = { failure = $0 }
        try app.grantCapabilities(#"{"host":["test.layout","test.done"]}"#)
        var heights: [String: [Int]] = [:]
        var top: Double?
        app.handle("test.layout") { data, _ in
            guard let layout = data as? [String: Any], let page = layout["page"] as? String,
                let height = layout["height"] as? NSNumber
            else { return }
            heights[page, default: []].append(height.intValue)
        }
        app.handle("test.done") { data, _ in
            top = ((data as? [String: Any])?["top"] as? NSNumber)?.doubleValue
        }
        // An engine runs while its view is in a window.
        let window = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first }.first)
        app.frame = window.bounds
        window.addSubview(app)
        defer { app.removeFromSuperview() }
        app.run(package)

        for _ in 0..<150 where top == nil && failure == nil {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTAssertNil(failure)
        // Without a status bar there is nothing to be under.
        XCTAssertGreaterThan(try XCTUnwrap(top), 0)
        for page in ["first", "pushed", "strip", "gone"] {
            let seen = heights[page] ?? []
            XCTAssertEqual(Set(seen).count, 1, "\(page): \(seen)")
        }
    }
}
