import Foundation

/// Turns to work on an App: one per App at a time and `limit` in all, first
/// come first served among the Apps that may take one. A turn ends with
/// `release`, which hands it to the next waiting for that App (or for a free
/// turn). A waiter that is cancelled leaves the queue with no turn, and the
/// turn it waited for stays with its owner.
public final class TurnGate: @unchecked Sendable {
    private struct Waiting {
        let id: UUID
        let appId: String
        let continuation: CheckedContinuation<Void, Error>
    }

    private let lock = NSLock()
    private let limit: Int
    private var running: Set<String> = []
    private var queue: [Waiting] = []

    /// `limit` turns in all (at least 1); no limit but one per App by default.
    public init(limit: Int = .max) { self.limit = max(1, limit) }

    /// How many wait for a turn now. Internal for tests.
    var waiting: Int { lock.withLock { queue.count } }

    /// Waits for `appId`'s turn; throws `CancellationError`, with no turn, if
    /// the task is cancelled first. A turn handed over as the task is
    /// cancelled is still taken (this returns): the caller gives it back with
    /// `release` like any other.
    public func acquire(_ appId: String) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                lock.lock()
                guard !Task.isCancelled else {
                    lock.unlock()
                    return continuation.resume(throwing: CancellationError())
                }
                queue.append(Waiting(id: id, appId: appId, continuation: continuation))
                let admitted = admitLocked()
                lock.unlock()
                admitted.forEach { $0.resume() }
            }
        } onCancel: {
            let withdrawn: Waiting? = lock.withLock {
                guard let index = queue.firstIndex(where: { $0.id == id }) else { return nil }
                return queue.remove(at: index)
            }
            withdrawn?.continuation.resume(throwing: CancellationError())
        }
    }

    /// Takes `appId`'s turn if it is free now.
    public func tryAcquire(_ appId: String) -> Bool {
        lock.withLock {
            guard running.count < limit, !running.contains(appId) else { return false }
            running.insert(appId)
            return true
        }
    }

    /// Gives back `appId`'s turn.
    public func release(_ appId: String) {
        lock.lock()
        running.remove(appId)
        let admitted = admitLocked()
        lock.unlock()
        admitted.forEach { $0.resume() }
    }

    /// Takes turns for the waiting that may run now. Under `lock`.
    private func admitLocked() -> [CheckedContinuation<Void, Error>] {
        var admitted: [CheckedContinuation<Void, Error>] = []
        var index = 0
        while index < queue.count && running.count < limit {
            guard !running.contains(queue[index].appId) else {
                index += 1
                continue
            }
            let next = queue.remove(at: index)
            running.insert(next.appId)
            admitted.append(next.continuation)
        }
        return admitted
    }
}
