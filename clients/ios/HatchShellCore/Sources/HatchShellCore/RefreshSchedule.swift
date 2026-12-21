import Foundation

/// When an engine checks its instance's platform UI package and trust
/// material (`docs/platform-ui-host.md`, "Revocation"): at once when it
/// starts, again 5 seconds after a check that failed and then at most a
/// minute apart while the engine runs, and at once when the app returns to
/// the foreground or the network comes back. A check under way is never cut
/// short; a nudge while one runs changes nothing, but a `recheck` while one
/// runs checks once more after it, at once if that check reached the
/// instance (else after the retry wait, as any failed check).
@MainActor
public final class RefreshSchedule {
    /// One check: true when it reached the instance, false to try again.
    private let check: () async -> Bool
    private let sleep: (TimeInterval) async throws -> Void
    /// The run under way (tests wait for it).
    private(set) var task: Task<Void, Never>?
    private var checking = false
    private var stopped = false
    private var again = false
    private var delay: TimeInterval

    public static let firstRetry: TimeInterval = 5
    public static let longestRetry: TimeInterval = 60

    public init(
        check: @escaping () async -> Bool,
        sleep: @escaping (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1e9)) }
    ) {
        self.check = check
        self.sleep = sleep
        delay = Self.firstRetry
    }

    /// Checks now, unless a check is under way: at the start, on returning
    /// to the foreground, when the network comes back.
    public func now() {
        guard !stopped, !checking else { return }
        task?.cancel()
        task = Task { [weak self] in await self?.run() }
    }

    /// Something the check reads changed (the trust store applied a newer
    /// revocation list for an App): checks now, or once more after a check
    /// under way, which may have read it before the change.
    public func recheck() {
        if checking { again = true } else { now() }
    }

    /// The engine stopped: no more checks.
    public func stop() {
        stopped = true
        task?.cancel()
        task = nil
    }

    private func run() async {
        while !stopped && !Task.isCancelled {
            checking = true
            let reached = await check()
            checking = false
            // A check that failed keeps its wait even if it asked for another
            // (its own failed trust update does): the next one reads the
            // change all the same, and a failing instance is not hammered.
            let more = again
            again = false
            if more, reached, !stopped {
                delay = Self.firstRetry
                continue
            }
            guard !stopped, !reached else {
                delay = Self.firstRetry
                return
            }
            let wait = delay
            delay = min(delay * 2, Self.longestRetry)
            do {
                try await sleep(wait)
            } catch {
                return
            }
        }
    }
}
