import Foundation
import HatchAppCore

/// One run of an App's background task.
public struct BackgroundTaskRequest: Equatable, Sendable {
    public let origin: String
    public let appId: String
    public let name: String
    /// When the run ends at the latest: Unix milliseconds, and in seconds
    /// from its start.
    public let deadline: Int
    public let limit: TimeInterval

    public init(origin: String, appId: String, name: String, deadline: Int, limit: TimeInterval) {
        self.origin = origin
        self.appId = appId
        self.name = name
        self.deadline = deadline
        self.limit = limit
    }
}

/// What came of a run, before `BackgroundTaskCenter` checks a failure.
public enum BackgroundTaskResult: Equatable, Sendable {
    case done
    case failed
    case timedOut
    /// Nothing the App did: see `BackgroundTaskOutcome.skipped`.
    case skipped
    /// Skipped because its instance did not answer, or not to this session:
    /// so would its other Apps' tasks be.
    case unreachable
    /// The App has no such task any more, or may not run one: archived,
    /// deleted, its grant or signing key revoked.
    case gone

    /// A run in an engine of its own. `accepted`: the App said it took the
    /// request.
    public init(_ outcome: HeadlessOutcome, accepted: Bool) {
        switch outcome {
        case .answered(let answer): self = answer.ok ? .done : .failed
        // Any other code is the host's: the engine was ended from outside.
        case .failed(let code): self = code == "app_error" ? .failed : .skipped
        case .timedOut(let ran): self = Self.timedOut(ran: ran, accepted: accepted)
        case .cancelled, .busy: self = .skipped
        case .refused(let error): self = Self.refused(error)
        }
    }

    /// An App that had the least time a run is worth and did not answer. One
    /// that never took the request does not know it: it registers no tasks
    /// any more.
    static func timedOut(ran: TimeInterval, accepted: Bool) -> BackgroundTaskResult {
        guard Int(ran * 1000) >= BackgroundSchedule.leastTime else { return .skipped }
        return accepted ? .timedOut : .gone
    }

    private static func refused(_ error: Error) -> BackgroundTaskResult {
        switch error {
        case is CancellationError: return .skipped
        case let error as PlatformError:
            // A proxy's answer is no word on the App.
            guard error.fromPlatform else { return .unreachable }
            if error.publicCode == "APP_ARCHIVED" { return .gone }
            return ["not_found", "permission_denied", "invalid_argument"].contains(error.code) ? .gone : .unreachable
        case let error as AppOpenFailure:
            // Only another deployment brings its package back.
            if ["APP_PACKAGE_UNAVAILABLE", "APP_NOT_NATIVE", "APP_NOT_DEPLOYED"].contains(error.publicCode) {
                return .gone
            }
            switch error.code {
            case AppOpenFailure.untrustedPackage, AppOpenFailure.notDeployed, AppOpenFailure.unsupportedRuntime:
                return .gone
            // It needs a newer Hatch: tried again, ever more rarely.
            case AppOpenFailure.incompatiblePackage: return .failed
            default: return .skipped
            }
        default: return .unreachable
        }
    }
}

extension BackgroundTaskResult {
    /// What was behind a failed run of the App: nil when it is the App's own
    /// failure, `unreachable` when its instance does not answer now, with
    /// this session, and `gone` when it says that the App may run no tasks.
    /// `describe` has `seconds`.
    public static func behindFailure(
        of appId: String, within seconds: TimeInterval, describe: @escaping @Sendable () async throws -> AppDescription
    ) async -> BackgroundTaskResult? {
        do {
            let app = try await HatchShellCore.within(seconds) { try await describe() }
            try app.checkHeadless(appId, capability: BackgroundTasks.capability, loaded: app.deploymentId)
            return nil
        } catch {
            return refused(error)
        }
    }
}

/// A call of an App that is open: whether it began while the App ran a
/// background task. It keeps that until its answer, which can come after the
/// run ended.
public enum OpenAppCall {
    @TaskLocal public static var inTask = false

    /// Whether a call to the App's backend may have changed what its widgets
    /// and Live Activities show, so that they are read again. Not one of a
    /// run that was refused with the session: that read would end the
    /// session, and a run ends none.
    public static func mayHaveActed(_ answer: [String: Any]) -> Bool {
        !(inTask && (answer["code"] as? String == "unauthenticated" || answer["status"] as? Int == 401))
    }
}

/// The background task an open App runs in its own engine: the request goes
/// to it as an event, and it answers with `started` and `done`.
@MainActor
public final class OpenAppTask {
    /// How long an open App has to say it took a request. One that iOS does
    /// not let run says nothing.
    public nonisolated static let acceptWithin: TimeInterval = 2

    private struct Waiting {
        let requestId: String
        var accepted = false
        let answer: CheckedContinuation<BackgroundTaskResult, Never>
        var timers: [Task<Void, Never>] = []
    }
    private var waiting: Waiting?
    private let acceptWithin: TimeInterval

    public init(acceptWithin: TimeInterval = OpenAppTask.acceptWithin) { self.acceptWithin = acceptWithin }

    /// Whether the App runs a task now.
    public var running: Bool { waiting != nil }

    public func run(_ request: BackgroundTaskRequest, send: ([String: Any]) -> Void) async -> BackgroundTaskResult {
        guard waiting == nil, !Task.isCancelled else { return .skipped }
        let id = UUID().uuidString
        return await withTaskCancellationHandler {
            await withCheckedContinuation { answer in
                waiting = Waiting(requestId: id, answer: answer)
                waiting?.timers = [
                    after(acceptWithin, id) { $0.accepted ? nil : .skipped },
                    after(request.limit, id) { .timedOut(ran: request.limit, accepted: $0.accepted) },
                ]
                send(BackgroundTasks.request(id: id, name: request.name, deadline: request.deadline))
            }
        } onCancel: {
            Task { @MainActor in self.finish(id, .skipped) }
        }
    }

    private func after(
        _ seconds: TimeInterval, _ id: String, _ result: @escaping @MainActor (Waiting) -> BackgroundTaskResult?
    ) -> Task<Void, Never> {
        Task { [weak self] in
            do { try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) } catch { return }
            guard let self, let waiting = self.waiting, waiting.requestId == id, let result = result(waiting) else {
                return
            }
            self.finish(id, result)
        }
    }

    /// The App took the request; false for one that waits no more.
    public func started(_ requestId: String) -> Bool {
        guard waiting?.requestId == requestId else { return false }
        waiting?.accepted = true
        return true
    }

    public func done(_ requestId: String, ok: Bool) -> Bool {
        guard waiting?.requestId == requestId else { return false }
        finish(requestId, ok ? .done : .failed)
        return true
    }

    /// Answers a host call of the App as `OpenAppCall`.
    public func call<T>(_ answer: @MainActor () async -> T) async -> T {
        await OpenAppCall.$inTask.withValue(running) { await answer() }
    }

    /// The App's session ends.
    public func end() {
        if let id = waiting?.requestId { finish(id, .skipped) }
    }

    private func finish(_ id: String, _ result: BackgroundTaskResult) {
        guard let done = waiting, done.requestId == id else { return }
        waiting = nil
        done.timers.forEach { $0.cancel() }
        done.answer.resume(returning: result)
    }
}

/// Answers `hatch.native.background-task.*` in an engine of the session
/// `token` on `origin`: the list and its status, and, in an App that is open
/// (`open`), the answers to the runs it was handed. In a task's own engine
/// those are its run's (`HeadlessRuns`).
public final class BackgroundTaskCalls: NativeCapabilityHandler {
    private let center: BackgroundTaskCenter
    private let origin: String
    private let token: String
    private let open: OpenAppTask?

    public init(center: BackgroundTaskCenter, origin: String, token: String, open: OpenAppTask? = nil) {
        self.center = center
        self.origin = origin
        self.token = token
        self.open = open
    }

    public var methods: Set<String> {
        let list: Set = [BackgroundTasks.setMethod, BackgroundTasks.statusMethod]
        return open == nil ? list : list.union([BackgroundTasks.startedMethod, BackgroundTasks.doneMethod])
    }

    public func call(_ method: String, _ args: [String: Any], scope: AppScope) async -> [String: Any] {
        // JSON values, carried across the actor hop as such.
        nonisolated(unsafe) let args = args
        nonisolated(unsafe) let answer = await answer(method, args, scope)
        return answer
    }

    @MainActor
    private func answer(_ method: String, _ args: [String: Any], _ scope: AppScope) -> [String: Any] {
        switch method {
        case BackgroundTasks.setMethod:
            return center.set(origin, token: token, appId: scope.appId, deploymentId: scope.deploymentId, args)
        case BackgroundTasks.statusMethod:
            return center.status(origin, token: token, appId: scope.appId)
        default: break
        }
        let name = BackgroundTasks.hostCall(method)
        guard let open, let requestId = args["requestId"] as? String else {
            return HostBridge.refuse("invalid_argument", "\(name) needs { requestId }.")
        }
        let waits: Bool
        if method == BackgroundTasks.startedMethod {
            waits = open.started(requestId)
        } else {
            guard let ok = args["ok"] as? NSNumber, CFGetTypeID(ok) == CFBooleanGetTypeID() else {
                return HostBridge.refuse("invalid_argument", "\(name) needs { requestId, ok }.")
            }
            waits = open.done(requestId, ok: ok.boolValue)
        }
        return waits ? ["ok": true] : HostBridge.refuse("not_found", "No request \(requestId) is waiting.")
    }
}
