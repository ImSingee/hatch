import Foundation
import HatchAppCore

/// Answers `hatch.native.media.*` in one engine of the session `token` on
/// `origin`, and tells it what its App plays.
@MainActor
public final class MediaCalls: NativeCapabilityHandler {
    /// What the engine runs, which decides what it may do.
    public enum Surface {
        /// The App. `inFront`: the user sees it now.
        case app(inFront: () -> Bool)
        /// One of its Desk widgets.
        case widget
        /// No window: a widget's button, or a background task.
        case headless
    }

    /// The engine is on screen: it hears of each second. Asked each time, as
    /// a section the user goes back to inside the platform UI tells no one.
    public var onScreen: () -> Bool = { false }
    let send: ([String: Any]) -> Void
    private let center: MediaCenter
    private let origin: String
    private let token: String
    private let appId: String
    private let surface: Surface
    /// Nil once the engine's session ended.
    private(set) var owner: MediaCenter.Owner?

    public init(
        center: MediaCenter, origin: String, token: String, appId: String, surface: Surface,
        send: @escaping ([String: Any]) -> Void
    ) {
        self.center = center
        self.origin = origin
        self.token = token
        self.appId = appId
        self.surface = surface
        self.send = send
        owner = center.owner(origin, token: token, appId: appId)
        center.add(self)
    }

    /// The engine ended: what it plays goes on.
    public func end() { owner = nil }

    /// Ends what the App plays, as the user closes it: also once this engine
    /// ended.
    public var userCloses: @MainActor () -> Void {
        guard case .app = surface, let owner else { return {} }
        return { [center] in center.stop(owner) }
    }

    /// Shows the App's video in `picture`.
    public func add(_ picture: MediaPicture) {
        if let owner { center.add(picture, for: owner) }
    }

    nonisolated public var methods: Set<String> {
        ["play", "pause", "resume", "stop", "next", "previous", "seek", "setRate", "status"]
    }

    nonisolated public func call(_ method: String, _ args: [String: Any], scope: AppScope) async -> [String: Any] {
        // JSON values, carried across the actor hop as such.
        nonisolated(unsafe) let args = args
        nonisolated(unsafe) let answer = await answer(method, args)
        return answer
    }

    private func answer(_ method: String, _ args: [String: Any]) -> [String: Any] {
        guard let owner, center.owner(origin, token: token, appId: appId) == owner else {
            return HostBridge.refuse("unauthenticated", "Sign in to this instance again.")
        }
        if method == "status" { return center.status(owner) }
        guard may(method) else {
            return HostBridge.refuse(
                "not_in_front",
                method == "play" ? "Only the App on screen starts to play." : "Only the App itself may do that.")
        }
        do {
            return ["ok": true, "state": try perform(method, args, owner) ?? NSNull()]
        } catch let error as PlatformError {
            return HostBridge.refuse(error.code, error.message)
        } catch {
            return HostBridge.refuse("internal", String(describing: error))
        }
    }

    private func may(_ method: String) -> Bool {
        switch surface {
        case .app(let inFront): return method != "play" || inFront()
        case .widget: return method == "pause" || method == "resume"
        case .headless: return false
        }
    }

    private func perform(_ method: String, _ args: [String: Any], _ owner: MediaCenter.Owner) throws
        -> [String: Any]?
    {
        switch method {
        case "play": return try center.play(owner, token: token, args)
        case "pause": return center.command(owner) { $0.pause() }
        case "resume": return center.command(owner) { $0.resume() }
        case "next": return center.command(owner) { $0.next() }
        case "previous": return center.command(owner) { $0.previous() }
        case "seek":
            let seconds = try MediaQueue.seconds(args["seconds"])
            return center.command(owner) { $0.seek(to: seconds) }
        case "setRate":
            let rate = try MediaQueue.rate(args["rate"])
            return center.command(owner) { $0.setRate(rate) }
        default:
            center.stop(owner)
            return nil
        }
    }
}
