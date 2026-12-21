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

    /// A fold as the payload carries it, at the half point UIKit lays
    /// out on: a region that moves by less (an animation's frames, a
    /// rounding difference between reads) is the same fold.
    public struct Fold: Equatable, Sendable {
        public var x: Double
        public var y: Double
        public var width: Double
        public var height: Double
        public var vertical: Bool
        public var halfOpened: Bool
    }

    /// The folds `regions` report. A region taller than it is wide runs top
    /// to bottom. A region the UI would refuse (not finite, out of range) is
    /// left out, so the others still reach it.
    public static func folds(_ regions: [Region]) -> [Fold] {
        regions.filter(isReadable).prefix(maxFolds).map { region in
            Fold(
                x: halfPoint(region.x), y: halfPoint(region.y), width: halfPoint(region.width),
                height: halfPoint(region.height), vertical: region.height > region.width,
                halfOpened: region.active)
        }
    }

    /// `window.changed`'s payload for `folds`: `folds: []` while the display
    /// does not fold (a closed foldable's outer display, a phone, a tablet).
    /// iOS displays fold without a hinge in the way, so none occludes.
    public static func payload(folds: [Fold]) -> [String: Any] {
        let entries = folds.map { fold -> [String: Any] in
            [
                "bounds": ["x": fold.x, "y": fold.y, "width": fold.width, "height": fold.height],
                "orientation": fold.vertical ? "vertical" : "horizontal",
                "state": fold.halfOpened ? "halfOpened" : "flat",
                "occludes": false,
            ]
        }
        return ["folds": entries]
    }

    /// `window.changed`'s payload for `regions`.
    public static func payload(_ regions: [Region]) -> [String: Any] {
        payload(folds: folds(regions))
    }

    private static func halfPoint(_ value: Double) -> Double {
        (value * 2).rounded() / 2
    }

    private static func isReadable(_ region: Region) -> Bool {
        [region.x, region.y].allSatisfy { $0.isFinite && abs($0) <= maxPoints }
            && [region.width, region.height].allSatisfy { $0.isFinite && $0 >= 0 && $0 <= maxPoints }
    }

    /// The first contract minor whose UI reads `window.changed`.
    public static let contractMinor = 7

    /// What the host tells the running engine about folds. The probe reads
    /// regions many times a second while layout settles; the engine hears
    /// only a change of the folds, and only once its UI said `hello` for a
    /// minor that reads them. At that `hello` it gets the folds as they are
    /// then, whatever changed before.
    public struct Reporter: Sendable {
        /// The folds read last; nil before the first read.
        public private(set) var folds: [Fold]?
        private var listening = false

        public init() {}

        /// The folds read last as a payload (none before the first read).
        public var payload: [String: Any] { WindowFolds.payload(folds: folds ?? []) }

        /// Reads `regions`: `changed` when the folds differ from those read
        /// last, and `send` the payload to send the engine now, if any.
        public mutating func read(_ regions: [Region]) -> (changed: Bool, send: [String: Any]?) {
            let next = WindowFolds.folds(regions)
            guard next != folds else { return (false, nil) }
            folds = next
            return (true, listening ? payload : nil)
        }

        /// A new engine's UI said `hello` with `contractMinor`: the payload
        /// to send it, or nil for a UI that predates folds (it would never
        /// listen, and the event would only wait in the engine).
        public mutating func hello(contractMinor: Int?) -> [String: Any]? {
            listening = (contractMinor ?? 0) >= WindowFolds.contractMinor
            guard listening else { return nil }
            // What it is told before the first read: no folds, which a read
            // of none then does not repeat.
            if folds == nil { folds = [] }
            return payload
        }

        /// The engine stopped: the next one hears nothing until its `hello`.
        public mutating func engineStopped() {
            listening = false
        }
    }
}
