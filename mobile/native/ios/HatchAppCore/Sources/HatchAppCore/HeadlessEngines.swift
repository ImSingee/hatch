import Foundation

/// The engines a runtime started with no window for glance taps, each from
/// the moment its start begins until it is released. Leaving the instance
/// (signing out, another instance) ends them all: each tap ends at once,
/// whether its App runs or its package still loads, and not at its timeout.
@MainActor
public final class HeadlessEngines {
    private var engines: [UUID: Engine] = [:]

    public init() {}

    /// The engines not released yet.
    public var count: Int { engines.count }

    /// Registers an engine whose start begins now. `failed` is the tap's
    /// (`HeadlessEngineLauncher.start`); `released` lets go of what the
    /// runtime holds for it (its view and bridge) and runs once.
    public func begin(failed: @escaping HeadlessEngineFailure, released: @escaping () -> Void = {}) -> Engine {
        let engine = Engine(owner: self, failed: failed, released: released)
        engines[engine.id] = engine
        return engine
    }

    /// Ends every engine from outside its tap; see `Engine.end`.
    public func endAll(code: String, message: String) {
        for engine in Array(engines.values) {
            engine.end(code: code, message: message)
        }
    }

    /// One engine's life. Its start checks `running` before each step that
    /// waits (the package loading) and before the App runs.
    @MainActor
    public final class Engine {
        public let id = UUID()
        private weak var owner: HeadlessEngines?
        private let failed: HeadlessEngineFailure
        private var released: (() -> Void)?
        public private(set) var running = true

        fileprivate init(owner: HeadlessEngines, failed: @escaping HeadlessEngineFailure, released: @escaping () -> Void) {
            self.owner = owner
            self.failed = failed
            self.released = released
        }

        /// Stops the engine from outside its tap and tells the tap, so it
        /// ends now; a released engine's tap has its outcome already.
        public func end(code: String, message: String) {
            let wasRunning = running
            release()
            if wasRunning { failed(code, message) }
        }

        /// Stops the engine; safe to call more than once.
        public func release() {
            running = false
            owner?.engines[id] = nil
            let released = self.released
            self.released = nil
            released?()
        }
    }
}
