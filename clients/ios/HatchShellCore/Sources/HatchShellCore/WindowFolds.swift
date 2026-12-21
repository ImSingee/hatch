import Foundation

/// Where the display folds across the platform UI's engine, as the host
/// reports it in `hatch.host.window.changed` (contract 1.7,
/// `docs/platform-ui-host.md`, "Folds"). The app target reads UIKit's
/// division reserved regions into `Region`s; this maps them to the payload.
public enum WindowFolds {
    /// A division reserved region of the engine's view: where the display
    /// folds, in the view's points, with the margin content keeps clear of.
    public struct Region: Equatable, Sendable {
        public var x: Double
        public var y: Double
        public var width: Double
        public var height: Double
        /// Whether UIKit counts the region active: the display is bent
        /// there. An inactive one is where a display open flat would bend.
        public var active: Bool

        public init(x: Double, y: Double, width: Double, height: Double, active: Bool) {
            self.x = x
            self.y = y
            self.width = width
            self.height = height
            self.active = active
        }
    }

    /// The most folds a payload carries, as the UI reads them (`MAX_FOLDS`).
    public static let maxFolds = 8
    /// The largest coordinate the UI takes, in points (`MAX_POINTS`).
    static let maxPoints = 100_000.0

    /// `window.changed`'s payload for `regions`: `folds: []` while the
    /// display does not fold (a closed foldable's outer display, a phone, a
    /// tablet). A region taller than it is wide runs top to bottom; iOS
    /// displays fold without a hinge in the way, so none occludes. A region
    /// the UI would refuse (not finite, out of range) is left out, so the
    /// others still reach it.
    public static func payload(_ regions: [Region]) -> [String: Any] {
        let folds = regions.filter(isReadable).prefix(maxFolds).map { region -> [String: Any] in
            [
                "bounds": ["x": region.x, "y": region.y, "width": region.width, "height": region.height],
                "orientation": region.height > region.width ? "vertical" : "horizontal",
                "state": region.active ? "halfOpened" : "flat",
                "occludes": false,
            ]
        }
        return ["folds": Array(folds)]
    }

    private static func isReadable(_ region: Region) -> Bool {
        [region.x, region.y].allSatisfy { $0.isFinite && abs($0) <= maxPoints }
            && [region.width, region.height].allSatisfy { $0.isFinite && $0 >= 0 && $0 <= maxPoints }
    }

    /// The regions reported last: the host sends `window.changed` again
    /// only when they change.
    public struct Reported: Sendable {
        private var last: [Region]?

        public init() {}

        /// Whether `regions` differ from those reported last; if so, they
        /// are now the ones reported.
        public mutating func update(_ regions: [Region]) -> Bool {
            guard regions != last else { return false }
            last = regions
            return true
        }

        /// The payload for the regions reported last (none before the
        /// first report).
        public var payload: [String: Any] { WindowFolds.payload(last ?? []) }
    }
}
