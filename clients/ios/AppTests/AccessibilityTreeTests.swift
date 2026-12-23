import NativeShell
import UIKit
import XCTest

/// What a screen reader reaches of the platform UI's pages (`@hatch/ui`): on
/// iOS a view with a name can stand for all that is in it, by its role, and
/// NSH's headless tests do not have the system's tree. The page is
/// `packages/hatch-platform-ui/app/dev/a11y-tree.tsx`.
@MainActor
final class AccessibilityTreeTests: XCTestCase {
    /// Every text and control of a page is reached, in order, in containers
    /// that have names; and no scroll view has one: Apple's own reading of
    /// the tree, which tools outside the app get, ends at one that does.
    func testNamedContainersKeepTheirContent() async throws {
        let bundle = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: "a11y-tree", withExtension: "js", subdirectory: "TestFixtures"))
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

        var tree = Tree(of: app)
        for _ in 0..<50 where tree.reached != Self.reached && failure == nil {
            try await Task.sleep(nanoseconds: 100_000_000)
            tree = Tree(of: app)
        }
        XCTAssertNil(failure)
        XCTAssertEqual(tree.reached, Self.reached)
        XCTAssertEqual(tree.names, ["Period", "Soil", "Beds", "Harvest", "Notes", "Empty shed"])
        XCTAssertEqual(tree.namedScrollViews, [])
        // The table keeps its cells in the tree. VoiceOver still passes them
        // over: NSH lays them out in views without a size. When it no longer
        // does, they move to `reached`.
        XCTAssertEqual(Set(tree.passedOver), ["Crop", "Weight", "Tomato 12"])
    }

    private static let reached = [
        "Garden", "Water in the morning", "Water now",
        "Day", "Week",
        "Soil", "Loam", "Sand",
        "Beds", "North bed", "South bed",
        "plan.pdf", "Remove plan.pdf",
        "Page 1 of 3", "Page 2 of 3", "Page 3 of 3",
        "West bed",
        "Frost tonight",
        "Nothing here yet",
        "Bed saved", "In the garden", "Undo bed",
    ]
}

/// The accessibility tree of a view as VoiceOver walks it: an element stands
/// for what is in it, and what is in a view without a width or a height is
/// passed over, though it is drawn.
@MainActor
private struct Tree {
    /// The elements' labels, in order.
    private(set) var reached: [String] = []
    /// Those in a view without a size.
    private(set) var passedOver: [String] = []
    /// The names of the containers.
    private(set) var names: [String] = []
    private(set) var namedScrollViews: [String] = []

    init(of view: UIView) {
        walk(view, sized: true)
    }

    private mutating func walk(_ view: UIView, sized: Bool) {
        if view.isHidden || view.alpha == 0 || view.accessibilityElementsHidden { return }
        // A scroll bar is an element while something reads the device's tree.
        if String(describing: type(of: view)).contains("ScrollIndicator") { return }
        if view.isAccessibilityElement {
            guard let label = view.accessibilityLabel else { return }
            if sized { reached.append(label) } else { passedOver.append(label) }
            return
        }
        // Any other view's label is NSH's own sum of what is in it.
        if view.accessibilityContainerType != .none, let name = view.accessibilityLabel {
            if view is UIScrollView { namedScrollViews.append(name) } else { names.append(name) }
        }
        let sized = sized && view.bounds.width > 0 && view.bounds.height > 0
        for child in view.subviews { walk(child, sized: sized) }
    }
}
