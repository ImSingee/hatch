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
    /// for good, and the page before it, empty if that one was replaced. The
    /// app then hears of the user's back.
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
        try await Task.sleep(nanoseconds: 1_500_000_000)
        let arrived = try await Self.states(in: app, until: Self.last) { failure != nil }
        XCTAssertNil(failure)
        XCTAssertEqual(arrived, Self.last)

        for navigation in Self.navigations(in: app) { navigation.popViewController(animated: true) }
        let back = try await Self.states(in: app, until: Self.below) { failure != nil }
        XCTAssertNil(failure)
        XCTAssertEqual(back, Self.below)
    }

    /// What the stacks show, once it is `expected`, or after five seconds.
    private static func states(
        in app: UIView, until expected: [String], or stop: () -> Bool
    ) async throws -> [String] {
        var states: [String] = []
        for _ in 0..<50 {
            states = navigations(in: app).map(state)
            if states == expected || stop() { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        return states
    }

    /// Replaced, pushed on, both; twelve stacks.
    private static let last = Array(repeating: ["1 last of 1", "2 last of 2", "2 last of 2"], count: 4).flatMap { $0 }
    /// One page back, where there is one.
    private static let below = Array(repeating: ["1 last of 1", "1 first of 1", "1 second of 1"], count: 4).flatMap { $0 }

    /// How many pages a stack has, and the content of the one on the screen:
    /// its last text, after the back button and the title.
    private static func state(_ navigation: UINavigationController) -> String {
        let pages = navigation.viewControllers.count
        if navigation.transitionCoordinator != nil { return "\(pages) changing" }
        guard let page = navigation.topViewController?.viewIfLoaded, page.window != nil else { return "\(pages) away" }
        return "\(pages) \(texts(in: page).last ?? "empty")"
    }

    /// The texts under `view`, as a screen reader is told them. A scroll bar
    /// has one too while something reads the device's accessibility tree.
    private static func texts(in view: UIView) -> [String] {
        if String(describing: type(of: view)).contains("ScrollIndicator") { return [] }
        return (view.accessibilityLabel.map { [$0] } ?? []) + view.subviews.flatMap(texts)
    }

    /// The stacks under `view`, in the order the UI has them.
    private static func navigations(in view: UIView) -> [UINavigationController] {
        if let navigation = view.next as? UINavigationController { return [navigation] }
        return view.subviews.flatMap(navigations)
    }
}
