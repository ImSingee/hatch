import Foundation

/// What the host hands a signed-in engine from outside the UI: a link the
/// user opened (`link.open`, 1.6) or a push they opened (`push.opened`,
/// 1.3).
public enum HostOpen: Equatable, Sendable {
    case link(path: String)
    case push(notificationId: String)

    public var isPush: Bool {
        if case .push = self { return true }
        return false
    }

    /// The event that carries it, and the capability the engine must have
    /// been given for it.
    public var event: (name: String, data: [String: Any], capability: HostContract.Capability) {
        switch self {
        case .link(let path): return (HostContract.Event.linkOpen.rawValue, ["path": path], .links)
        case .push(let id): return (HostContract.Event.pushOpened.rawValue, ["notificationId": id], .push)
        }
    }
}

/// Where an open goes, given the instance the app shows.
public enum OpenPlan: Equatable, Sendable {
    /// To that instance's engine, which shows it already.
    case deliver(String)
    /// Nothing signed in is shown: kept for the next signed-in engine.
    case hold
    /// To another instance this device is signed in to: its engine starts
    /// first, after the user agreed when `confirm`.
    case switchTo(String, confirm: Bool)
    /// To an instance this device holds no session for: nothing opens.
    case unavailable(String)

    /// `instance` is the one the open names (nil: the one shown). A link
    /// from outside asks before it leaves the instance shown; a push from
    /// the instance that sent it (`trusted`) does not.
    public static func of(
        instance: String?, trusted: Bool, shown: String?, signedIn: (String) -> Bool
    ) -> OpenPlan {
        guard let instance else { return shown.map { .deliver($0) } ?? .hold }
        if instance == shown { return .deliver(instance) }
        guard signedIn(instance) else { return .unavailable(instance) }
        return .switchTo(instance, confirm: !trusted)
    }
}

/// The one open waiting for a signed-in engine to listen: sent once that
/// engine said `hello` (NSH keeps an event until the UI listens for it),
/// so an engine replaced before it ran (a staged package refused, a
/// switch) leaves it for the next one. A newer open replaces it; one older
/// than `lifetime` is dropped.
@MainActor
public final class PendingOpens {
    public static let lifetime: TimeInterval = 300

    private var pending: (instance: String?, open: HostOpen, at: Date)?
    private let now: () -> Date

    public init(now: @escaping () -> Date = Date.init) {
        self.now = now
    }

    /// Keeps `open` for `instance`'s engine (nil: the next signed-in one).
    public func put(_ open: HostOpen, for instance: String?) {
        pending = (instance, open, now())
    }

    /// The open for an engine of `origin` that just said `hello`, taken.
    public func take(for origin: String) -> HostOpen? {
        guard let pending else { return nil }
        guard now().timeIntervalSince(pending.at) <= Self.lifetime else {
            self.pending = nil
            return nil
        }
        guard pending.instance == nil || pending.instance == origin else { return nil }
        self.pending = nil
        return pending.open
    }

    /// Drops what waits for `origin` (its session ended, or the user
    /// declined to switch to it).
    public func drop(for origin: String?) {
        if pending?.instance == origin { pending = nil }
    }
}
