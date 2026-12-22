import NativeShell
import UIKit
import XCTest

/// Pages that change while UIKit is still showing the first one: the
/// platform UI's `NavStack` (`@hatch/ui`) on the real navigation controller,
/// which NSH's headless tests do not have.
@MainActor
final class EarlyPagesTests: XCTestCase {
    /// Every stack ends on its last page, with the page's content in it. A
    /// slide that starts too early never ends: its stack keeps a transition
    /// for good, and the page before it, empty if that one was replaced.
    func testPagesChangedAtTheStartArrive() async throws {
        let bundle = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: "early-pages", withExtension: "js", subdirectory: "TestFixtures"))
        let app = NshAppView()
        var failure: String?
        app.onError = { failure = $0 }
        // An engine runs while its view is in a window.
        let window = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first }.first)
        app.frame = window.bounds
        window.addSubview(app)
        defer { app.removeFromSuperview() }
        try app.loadBundle(at: bundle)

        // A slide that waits to start looks like one that is over: past the
        // last change, and the slides it can start.
        try await Task.sleep(nanoseconds: 1_000_000_000)
        var stacks: [String] = []
        for _ in 0..<50 {
            stacks = Self.navigations(in: app).map(Self.state)
            if stacks == Self.expected || failure != nil { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTAssertNil(failure)
        XCTAssertEqual(stacks, Self.expected)
    }

    /// Replaced, pushed on, both; twelve stacks.
    private static let expected = Array(repeating: ["1 last", "2 last", "2 last"], count: 4).flatMap { $0 }

    /// How many pages a stack has, and the content of the one on the screen:
    /// its last text, after the back button and the title.
    private static func state(_ navigation: UINavigationController) -> String {
        let pages = navigation.viewControllers.count
        if navigation.transitionCoordinator != nil { return "\(pages) changing" }
        guard let page = navigation.topViewController?.viewIfLoaded, page.window != nil else { return "\(pages) away" }
        return "\(pages) \(texts(in: page).last ?? "empty")"
    }

    /// The texts under `view`, as a screen reader is told them.
    private static func texts(in view: UIView) -> [String] {
        (view.accessibilityLabel.map { [$0] } ?? []) + view.subviews.flatMap(texts)
    }

    /// The stacks under `view`, in the order the UI has them.
    private static func navigations(in view: UIView) -> [UINavigationController] {
        if let navigation = view.next as? UINavigationController { return [navigation] }
        return view.subviews.flatMap(navigations)
    }
}
