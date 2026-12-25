import Foundation

/// Whether an engine started the instance's package (`docs/platform-ui-host.md`,
/// "Fallback": "The engine failed to start the instance's package"). The
/// package started once the UI called `hello` with a contract major the host
/// serves. It did not start when the engine reported an error before that,
/// when the UI asked for a major the host does not serve (it refuses the
/// host), or when no `hello` came within `timeout` in front. Time in the
/// background does not count: iOS starts the app there for a glance tap or a
/// background refresh and suspends it soon after, with the UI not running.
/// `failed` is called at most once, on a later turn of the main queue, never inside the engine's
/// own callback.
@MainActor
public final class StartWatch {
    public nonisolated static let defaultTimeout: TimeInterval = 20

    private let major: Int
    private let timeout: TimeInterval
    private let sleep: @Sendable (TimeInterval) async throws -> Void
    private var failed: (() -> Void)?
    private var timer: Task<Void, Never>?
    public private(set) var settled = false

    public init(
        major: Int, inFront: Bool = true, timeout: TimeInterval = defaultTimeout,
        sleep: @escaping @Sendable (TimeInterval) async throws -> Void = {
            try await Task.sleep(nanoseconds: UInt64($0 * 1e9))
        },
        failed: @escaping () -> Void
    ) {
        self.major = major
        self.timeout = timeout
        self.sleep = sleep
        self.failed = failed
        setInFront(inFront)
    }

    /// The app came to the front, where the UI has the whole `timeout`, or
    /// left it.
    public func setInFront(_ inFront: Bool) {
        timer?.cancel()
        timer = nil
        guard inFront, !settled else { return }
        timer = Task { [weak self, timeout, sleep] in
            do { try await sleep(timeout) } catch { return }
            // A timer stopped as its time ran out decides nothing.
            guard !Task.isCancelled else { return }
            self?.fail()
        }
    }

    /// The UI called `hello` with `contractMajor`.
    public func hello(contractMajor: Int?) {
        guard contractMajor == major else { return fail() }
        settle()
    }

    /// The engine reported an error.
    public func error() {
        fail()
    }

    /// The engine stopped: nothing more to decide.
    public func cancel() {
        settle()
    }

    private func settle() {
        guard !settled else { return }
        settled = true
        timer?.cancel()
        failed = nil
    }

    private func fail() {
        guard !settled, let failed else { return }
        settle()
        DispatchQueue.main.async { failed() }
    }
}
