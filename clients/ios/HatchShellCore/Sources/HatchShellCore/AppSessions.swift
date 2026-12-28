import Foundation
import HatchAppCore

/// A widget's footprint on the Desk grid: up to 12 columns and 100 rows.
public struct WidgetUnits: Equatable, Sendable {
    public let w: Int
    public let h: Int

    public init?(w: Int, h: Int) {
        guard (1...12).contains(w), (1...100).contains(h) else { return nil }
        self.w = w
        self.h = h
    }

    /// Units as the UI sends them: whole numbers only.
    public static func read(_ value: Any?) -> WidgetUnits? {
        guard let value = value as? [String: Any], let w = value["w"] as? NSNumber, let h = value["h"] as? NSNumber,
            CFGetTypeID(w) != CFBooleanGetTypeID(), CFGetTypeID(h) != CFBooleanGetTypeID(),
            w.doubleValue == Double(w.intValue), h.doubleValue == Double(h.intValue)
        else { return nil }
        return WidgetUnits(w: w.intValue, h: h.intValue)
    }

    public var json: [String: Any] { ["w": w, "h": h] }
}

/// `apps.open`'s `widget`: the Desk placement a `widget:<id>` surface
/// shows, and its units at the open.
public struct WidgetOpen: Equatable, Sendable {
    /// The widget's id in the App's manifest.
    public let widgetId: String
    /// The placement: a widget placed twice runs twice. Letters, digits,
    /// `_` and `-` only, so it may name a directory.
    public let instanceId: String
    public let units: WidgetUnits

    public init(widgetId: String, instanceId: String, units: WidgetUnits) {
        self.widgetId = widgetId
        self.instanceId = instanceId
        self.units = units
    }

    /// As long as the Desk sends (`desk.ts` keeps ids to 191; a manifest
    /// sets no length).
    static func isName(_ value: String) -> Bool {
        (1...191).contains(value.utf8.count) && value.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil
    }
}

/// What the platform UI asks `apps.open` for (`docs/platform-ui-host.md`,
/// "App sessions").
public struct AppOpenRequest: Equatable, Sendable {
    public let appId: String
    public let slug: String?
    public let name: String?
    /// The runtime the UI read; the host checks it again from `GetApp`.
    public let runtime: String?
    public let surface: String
    public let route: String
    /// With a `widget:<id>` surface only.
    public let widget: WidgetOpen?

    public init(
        appId: String, slug: String? = nil, name: String? = nil, runtime: String? = nil, surface: String = "app",
        route: String = "", widget: WidgetOpen? = nil
    ) {
        self.appId = appId
        self.slug = slug
        self.name = name
        self.runtime = runtime
        self.surface = surface
        self.route = route
        self.widget = widget
    }

    /// Nil for a request the UI could not have sent.
    public static func read(_ input: [String: Any]) -> AppOpenRequest? {
        guard let appId = input["appId"] as? String, AppScope.isAppId(appId) else { return nil }
        func optional(_ key: String, limit: Int) -> String?? {
            switch input[key] {
            case nil, is NSNull: return .some(nil)
            case let value as String where value.utf8.count <= limit: return .some(value)
            default: return nil
            }
        }
        guard let slug = optional("slug", limit: 191), let name = optional("name", limit: 1024),
            let runtime = optional("runtime", limit: 64), let surface = input["surface"] as? String,
            surface.utf8.count <= 256,
            let route = optional("route", limit: HostBridge.maxRouteLength)
        else { return nil }
        var widget: WidgetOpen?
        if surface.hasPrefix("widget:") {
            // A widget surface names a valid widget and comes with its
            // placement and units.
            let widgetId = String(surface.dropFirst("widget:".count))
            guard WidgetOpen.isName(widgetId), let open = input["widget"] as? [String: Any],
                let instanceId = open["instanceId"] as? String, WidgetOpen.isName(instanceId),
                let units = WidgetUnits.read(open["units"])
            else { return nil }
            widget = WidgetOpen(widgetId: widgetId, instanceId: instanceId, units: units)
        }
        return AppOpenRequest(
            appId: appId, slug: slug, name: name, runtime: runtime, surface: surface, route: route ?? "", widget: widget)
    }
}

/// Why an App did not open: one of the contract's codes, and a message for
/// logs.
public struct AppOpenFailure: Error, Equatable, CustomStringConvertible {
    public let code: String
    public let message: String
    /// The platform's own code for it, when the platform refused.
    public let publicCode: String?
    public var description: String { "\(code): \(message)" }

    public init(_ code: String, _ message: String, publicCode: String? = nil) {
        self.code = code
        self.message = message
        self.publicCode = publicCode
    }

    public static let notFound = "not_found"
    public static let notDeployed = "not_deployed"
    public static let unsupportedRuntime = "unsupported_runtime"
    public static let packageUnavailable = "package_unavailable"
    public static let untrustedPackage = "untrusted_package"
    public static let incompatiblePackage = "incompatible_package"
    /// A web App or a page was led to one the app may not show.
    public static let pageRefused = "page_refused"
    public static let tooMany = "too_many"

    /// The key was revoked after the package opened and before its App ran.
    /// Not `untrustedPackage`: the next start asks for the package the
    /// instance signed again, so a background task is only skipped.
    public static let revokedAsItStarted = AppOpenFailure(
        packageUnavailable, "The App's package was revoked as it started.")

    /// Why no App opens once the user signed out (or the engine stops): the
    /// contract has no code of its own for it, and the UI is going away.
    public static func signedOut(_ message: String) -> AppOpenFailure {
        AppOpenFailure(packageUnavailable, message)
    }

    /// The instance's `GetApp` failed.
    public static func describing(_ error: Error) -> AppOpenFailure {
        guard let error = error as? PlatformError else {
            return AppOpenFailure(packageUnavailable, String(describing: error))
        }
        switch error.code {
        case "not_found", "permission_denied", "invalid_argument": return AppOpenFailure(notFound, error.message)
        case "unauthenticated": return signedOut(error.message)
        default: return AppOpenFailure(packageUnavailable, error.message)
        }
    }

    /// The runtime of the App's live deployment, or why it has none the
    /// host can show.
    public static func runtime(of app: AppDescription) throws -> String {
        guard !app.archived, app.deploymentId != nil else {
            throw AppOpenFailure(notDeployed, "The App has no live deployment.")
        }
        switch app.runtime {
        // The UI checks this before it asks; a deployment that changed
        // since has, for the contract, nothing live to run.
        case nil: throw AppOpenFailure(notDeployed, "The App's live deployment has no frontend.")
        case "native", "web": return app.runtime!
        case let other?: throw AppOpenFailure(unsupportedRuntime, "This app cannot show a \(other) frontend.")
        }
    }

    /// The trust store refused the package. NSH says so in words: a package
    /// for a newer runtime (or in a format this one does not read), or older
    /// than a build the store accepted, is incompatible; any other refusal
    /// (its signature, a revoked or unknown key, a damaged file) is a failed
    /// verification.
    public static func refused(_ message: String) -> AppOpenFailure {
        let incompatible = [
            "or newer; the host runs", "or newer; this runtime is", "a newer runtime does",
            "this runtime reads", "this runtime knows",
            "which the host does not link", "is older than build", "is not newer than the installed build",
        ]
        let code = incompatible.contains { message.contains($0) } ? incompatiblePackage : untrustedPackage
        return AppOpenFailure(code, message)
    }
}

/// One running App session: a native App's engine or a web App's view.
@MainActor
public protocol AppSessionRunner: AnyObject {
    /// The package it runs; nil for a web App and a page.
    var package: RunningPackage? { get }
    /// Ends it for good; the session's view goes with it.
    func stop()
    /// What the user's close ends that `stop` leaves, such as the App's
    /// sound. It may be called after `stop` and keeps no engine.
    var userCloses: @MainActor () -> Void { get }
    /// The App's theme changed (`hatch.theme`).
    func theme(_ theme: NativeTheme)
    /// Whether the user can see it, or the app went to the background.
    func visibilityChanged(_ visible: Bool)
    /// Shown in a surface that is in a window now.
    var isOnScreen: Bool { get }
    /// A widget session's card spans other units now (`hatch.widget.units`).
    func widgetUnits(_ units: WidgetUnits)
    /// The user refreshed a widget session (`hatch.widget.refresh`).
    func widgetRefresh(requestId: String)
    /// Has the App that is open run one of its background tasks.
    func backgroundTask(_ request: BackgroundTaskRequest) async -> BackgroundTaskResult
    /// Whether the App that is open can run and answer requests of
    /// `capability`: a widget's or a Live Activity's taps, or its actions.
    func takesRequests(of capability: String) -> Bool
    /// Has the App that is open run one; cancelled, it ends.
    func request(_ request: AppRequest) async -> AppRequestOutcome
}

extension AppSessionRunner {
    public var package: RunningPackage? { nil }
    public var userCloses: @MainActor () -> Void { {} }
    public func widgetUnits(_ units: WidgetUnits) {}
    public func widgetRefresh(requestId: String) {}
    public func backgroundTask(_ request: BackgroundTaskRequest) async -> BackgroundTaskResult { .skipped }
    public func takesRequests(of capability: String) -> Bool { false }
    public func request(_ request: AppRequest) async -> AppRequestOutcome { .failed }
}

/// A native App's package as a session runs it: its file in the cache
/// (`AppPackages`) is checked again when a key is revoked, if it is still the
/// one of `sha256` (the instance may sign a build again).
public struct RunningPackage: Equatable, Sendable {
    public let appId: String
    public let build: Int
    public let sha256: String

    public init(appId: String, build: Int, sha256: String) {
        self.appId = appId
        self.build = build
        self.sha256 = sha256
    }
}

/// What a widget engine said, for the `widgets.*` events.
public enum WidgetReport: Equatable, Sendable {
    /// Its entry module ran.
    case started
    /// `hatch.widget.refreshable`.
    case refreshable(Bool)
    /// `hatch.widget.refreshed`.
    case refreshed(requestId: String, ok: Bool)
}

/// What a running session tells the host, bound to its session.
public struct AppSessionEvents {
    /// The session's id, as the platform UI knows it.
    public let session: String
    /// Ends the session from the runner's side (it crashed, its sign-in
    /// lapsed) with an `apps.closed` reason. Before the launch answers it
    /// does nothing, so a launch that fails throws instead.
    public let end: @MainActor (String) -> Void
    /// A widget session's reports.
    public let widget: @MainActor (WidgetReport) -> Void
    /// The App asked to open an App (`hatch.nav.open`): `apps.navigate`.
    public let navigate: @MainActor (_ slug: String, _ route: String) -> OpenAppResult
    /// Whether the user sees the App, or just opened it.
    public let inFront: @MainActor () -> Bool

    public init(
        session: String,
        end: @escaping @MainActor (String) -> Void, widget: @escaping @MainActor (WidgetReport) -> Void = { _ in },
        navigate: @escaping @MainActor (String, String) -> OpenAppResult = { _, _ in .unavailable },
        inFront: @escaping @MainActor () -> Bool = { false }
    ) {
        self.session = session
        self.end = end
        self.widget = widget
        self.navigate = navigate
        self.inFront = inFront
    }
}

/// Starts the runners of App sessions.
@MainActor
public protocol AppSessionLauncher: AnyObject {
    /// Starts `request`'s App (or one of its widgets) and answers once it
    /// runs, or throws `AppOpenFailure`.
    func launch(_ request: AppOpenRequest, events: AppSessionEvents) async throws -> AppSessionRunner
    /// Shows the instance's page at `path` (`InstancePages`), signed in as
    /// the user, or throws `AppOpenFailure`.
    func launchPage(_ path: String, events: AppSessionEvents) async throws -> AppSessionRunner
}

/// A `HatchAppSurface` the platform UI rendered, by its `viewId`.
@MainActor
public protocol AppSurfaceSlot: AnyObject {
    /// Moves the session's view into this surface, out of any it showed in.
    func show(_ runner: AppSessionRunner)
}

/// The App sessions of one engine of the platform UI, for the signed-in
/// instance it runs for: `apps.open`, `apps.attach`, `apps.close` and the
/// sessions' ends (`apps.closed`). The Desk's rules decide how many App
/// sessions run (`RunLedger`): at the limit the session shown least
/// recently ends (`evicted`), and one off screen ends (`closed`) once it
/// waited the user's background minutes. Desk widgets run as
/// sessions of their own, one per placement, counted apart: the UI runs
/// them only while the Desk shows, so they never evict an App, never wait
/// out the background minutes and end only when the UI closes them, past
/// `widgetLimit` or at sign-out. A session outlives the surfaces that show
/// it.
@MainActor
public final class AppSessions {
    public enum Reason {
        public static let closed = "closed"
        public static let crashed = "crashed"
        public static let evicted = "evicted"
        public static let signedOut = "signed_out"
    }

    private struct Session {
        let id: String
        let key: String
        let runner: AppSessionRunner
        let widget: Bool
        /// The App it runs; nil for a page.
        let appId: String?
        /// The user saw it, now or before.
        var wasShown = false
    }

    /// The most widget sessions that run at once.
    public static let widgetLimit = 12

    private final class WeakSlot {
        weak var slot: AppSurfaceSlot?
        init(_ slot: AppSurfaceSlot) { self.slot = slot }
    }

    private let launcher: AppSessionLauncher
    private let closed: (String, String) -> Void
    private let send: (String, [String: Any]) -> Void
    /// Apps closed other than by the user, by key, until they run again.
    private var restarting: [String: (sessionId: String, userCloses: @MainActor () -> Void)] = [:]
    private let ledger: RunLedger
    /// Whether an App off screen keeps running, for as long as iOS lets it.
    private let stays: Bool
    private let leaves: @MainActor (_ slug: String, _ route: String) -> Bool
    private let now: () -> ContinuousClock.Instant
    private let sleep: @Sendable (TimeInterval) async throws -> Void
    private var sessions: [String: Session] = [:]
    private var byKey: [String: String] = [:]
    private var opening: [String: Task<[String: Any], Never>] = [:]
    /// Sessions whose launch has not returned yet, and the reason any of
    /// their runners already ended with.
    private var starting: Set<String> = []
    private var endedWhileStarting: [String: String] = [:]
    /// Widget opens admitted and still starting.
    private var openingWidgets = 0
    private var slots: [String: WeakSlot] = [:]
    /// `apps.attach` calls whose surface has no `viewId` yet.
    private var waiting: [String: [(sessionId: String, answer: CheckedContinuation<Bool, Never>)]] = [:]
    private var visible: Set<String> = []
    private var appActive = true
    private var timer: Task<Void, Never>?
    /// Ended for good (the engine stops, or the user signed out).
    public private(set) var stopped = false
    /// How many revocations came, and what the last one refuses.
    private var revocations = 0
    private var refuses: (RunningPackage) async -> Bool = { _ in false }
    /// The themes its Apps start with (`PlatformEngineHost`).
    public weak var themes: EngineThemes?

    /// `closed` sends `apps.closed` (session id, reason), `send` the
    /// sessions' other events (`widgets.*`, `apps.navigate`). `stays`: no App
    /// ends for its time off screen (the app made for one App). `leaves`:
    /// whether an App that opens another leaves this app for it, and then the
    /// UI hears nothing. `sleep` and `now` are the clock of the background
    /// time.
    public init(
        launcher: AppSessionLauncher, limit: Int, stays: Bool = false,
        leaves: @escaping @MainActor (_ slug: String, _ route: String) -> Bool = { _, _ in false },
        closed: @escaping (String, String) -> Void,
        send: @escaping (String, [String: Any]) -> Void = { _, _ in },
        now: @escaping () -> ContinuousClock.Instant = { .now },
        sleep: @escaping @Sendable (TimeInterval) async throws -> Void = {
            try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000))
        }
    ) {
        self.launcher = launcher
        self.closed = closed
        self.send = send
        ledger = RunLedger(limit: limit)
        self.stays = stays
        self.leaves = leaves
        self.now = now
        self.sleep = sleep
    }

    public var sessionIds: [String] { Array(sessions.keys) }

    // MARK: - Calls

    /// `apps.open`: the session that runs the App on that surface, or a new
    /// one once it started. Opens of the same App and surface share one
    /// start.
    public func open(_ request: AppOpenRequest) async -> [String: Any] {
        guard !stopped else { return Self.answer(AppOpenFailure.signedOut("Signed out.")) }
        let key: String
        if let widget = request.widget {
            key = "\(request.appId)\n\(request.surface)\n\(widget.instanceId)"
        } else if request.surface == "app" {
            key = "\(request.appId)\napp"
        } else {
            return Self.answer(
                AppOpenFailure(AppOpenFailure.unsupportedRuntime, "This app shows no \(request.surface) surface."))
        }
        if let id = byKey[key] { return ["sessionId": id, "presentation": "embedded"] }
        if let started = opening[key] { return await started.value }
        // Widgets are admitted as they are asked for: a Desk that opens
        // more than the limit at once gets `too_many` for the extra ones.
        if request.widget != nil {
            guard sessions.values.filter(\.widget).count + openingWidgets < Self.widgetLimit else {
                return Self.answer(AppOpenFailure(AppOpenFailure.tooMany, "Too many widgets run at once."))
            }
            openingWidgets += 1
        }
        let id = UUID().uuidString.lowercased()
        let started = Task {
            // Once it runs (counted as a session) or failed, in one turn.
            defer { if request.widget != nil { openingWidgets -= 1 } }
            return await start(id: id, key: key, route: request.route, appId: request.appId, widget: request.widget != nil) {
                events in
                try await launcher.launch(request, events: events)
            }
        }
        opening[key] = started
        let answer = await started.value
        if opening[key] == started { opening[key] = nil }
        return answer
    }

    /// `apps.open` for a page of the instance: a session of its own
    /// each time, so a page never shows another's address. It counts as an
    /// App does; the App the user came from was on screen last, so it is
    /// the last one a page ends.
    public func openPage(_ path: String) async -> [String: Any] {
        guard !stopped else { return Self.answer(AppOpenFailure.signedOut("Signed out.")) }
        let id = UUID().uuidString.lowercased()
        let key = "page\n\(id)"
        let started = Task {
            await start(id: id, key: key, route: "", appId: nil, widget: false) { events in
                try await launcher.launchPage(path, events: events)
            }
        }
        opening[key] = started
        defer { opening[key] = nil }
        return await started.value
    }

    private func start(
        id: String, key: String, route: String, appId: String?, widget: Bool,
        launch: (AppSessionEvents) async throws -> AppSessionRunner
    ) async -> [String: Any] {
        // What the user sees as they ask, which the UI may have changed
        // without a word: it is the last this session may end.
        refreshVisibility()
        let runner: AppSessionRunner
        let events = AppSessionEvents(
            session: id,
            end: { [weak self] reason in self?.ended(id, reason: reason) },
            widget: { [weak self] report in self?.report(id, report) },
            navigate: { [weak self] slug, route in
                self?.navigate(id, widget: widget, slug: slug, route: route) ?? .unavailable
            },
            inFront: { [weak self] in self?.inFront(id, widget: widget) ?? false })
        starting.insert(id)
        defer {
            starting.remove(id)
            endedWhileStarting[id] = nil
        }
        let before = revocations
        let theme = appId.flatMap { themes?.current($0) }
        do {
            runner = try await launch(events)
        } catch let failure as AppOpenFailure where !stopped {
            return Self.answer(failure)
        } catch {
            // Cancelled by `endAll`, or failed meanwhile: either way ended.
            if stopped { return Self.answer(AppOpenFailure.signedOut("Signed out.")) }
            return Self.answer(AppOpenFailure(AppOpenFailure.packageUnavailable, String(describing: error)))
        }
        let revoked = await isRevoked(runner, since: before)
        // The engine stopped while it started: answered to no one.
        guard !stopped else {
            runner.stop()
            return Self.answer(AppOpenFailure.signedOut("Signed out."))
        }
        // Its runner ended before this turn (a web App's page that died
        // right after it loaded): nothing runs, so the open fails.
        if let reason = endedWhileStarting[id] {
            runner.stop()
            return Self.answer(
                AppOpenFailure(AppOpenFailure.packageUnavailable, "The App ended as it started (\(reason))."))
        }
        guard !revoked else {
            runner.stop()
            return Self.answer(AppOpenFailure.revokedAsItStarted)
        }
        sessions[id] = Session(id: id, key: key, runner: runner, widget: widget, appId: appId)
        byKey[key] = id
        restarting[key] = nil
        if !widget {
            for victim in ledger.start(key, route: route, now: now()) {
                if let victimId = byKey[victim] { end(victimId, reason: Reason.evicted) }
            }
        }
        // One read while it started: it may have been given the one before.
        if let now = appId.flatMap({ themes?.current($0) }), now != theme { runner.theme(now) }
        runner.visibilityChanged(false)
        refreshVisibility()
        return ["sessionId": id, "presentation": "embedded"]
    }

    public static func answer(_ failure: AppOpenFailure) -> [String: Any] {
        ["error": ["code": failure.code, "message": failure.message]]
    }

    /// `apps.attach`: shows the session in the surface `viewId`, once that
    /// surface has its `viewId`; false when the session ended.
    public func attach(sessionId: String, viewId: String) async -> Bool {
        guard sessions[sessionId] != nil else { return false }
        if let slot = slots[viewId]?.slot {
            show(sessionId, in: slot)
            return true
        }
        return await withCheckedContinuation { answer in
            waiting[viewId, default: []].append((sessionId, answer))
        }
    }

    /// `apps.close`: ends the session; one that ended changes nothing. The
    /// UI asked, so no `apps.closed` goes back. `byUser`: the user closed the
    /// App; the UI also closes one to start it again, and the user may still
    /// close that one before it does.
    public func close(sessionId: String, byUser: Bool = false) {
        guard let session = sessions[sessionId] else {
            if byUser, let (key, left) = restarting.first(where: { $0.value.sessionId == sessionId }) {
                restarting[key] = nil
                left.userCloses()
            }
            return
        }
        let userCloses = session.runner.userCloses
        if byUser {
            userCloses()
        } else if !session.widget {
            restarting[session.key] = (sessionId, userCloses)
        }
        end(sessionId, reason: nil)
    }

    /// `widgets.units`: a running widget session's card spans `units` now.
    public func widgetUnits(sessionId: String, units: WidgetUnits) {
        guard let session = sessions[sessionId], session.widget else { return }
        session.runner.widgetUnits(units)
    }

    /// `widgets.refresh`: the user refreshed a running widget session.
    public func widgetRefresh(sessionId: String, requestId: String) {
        guard let session = sessions[sessionId], session.widget else { return }
        session.runner.widgetRefresh(requestId: requestId)
    }

    /// A widget's report, as its `widgets.*` event. One that comes before
    /// the open's answer still goes: the UI keeps it until the answer.
    private func report(_ sessionId: String, _ report: WidgetReport) {
        guard !stopped else { return }
        switch report {
        case .started:
            send(HostContract.Event.widgetsStarted.rawValue, ["sessionId": sessionId])
        case .refreshable(let supported):
            send(HostContract.Event.widgetsRefreshable.rawValue, ["sessionId": sessionId, "supported": supported])
        case .refreshed(let requestId, let ok):
            send(
                HostContract.Event.widgetsRefreshed.rawValue,
                ["sessionId": sessionId, "requestId": requestId, "ok": ok])
        }
    }

    /// The App asked to open another. One the user does not see would pull
    /// them out of what they do, so it is refused.
    private func navigate(_ sessionId: String, widget: Bool, slug: String, route: String) -> OpenAppResult {
        // To ask may end a session that is past its background minutes.
        guard inFront(sessionId, widget: widget) else { return runs(sessionId) ? .notInFront : .unavailable }
        if leaves(slug, route) { return .opened }
        send(HostContract.Event.appsNavigate.rawValue, ["sessionId": sessionId, "slug": slug, "route": route])
        return .opened
    }

    private func runs(_ sessionId: String) -> Bool {
        !stopped && (sessions[sessionId] != nil || starting.contains(sessionId))
            && endedWhileStarting[sessionId] == nil
    }

    /// Whether the user sees the session. One that was not shown yet counts,
    /// as when an App moves on at once: they just opened it. A widget has no
    /// such start.
    private func inFront(_ sessionId: String, widget: Bool) -> Bool {
        // What shows may have changed inside the UI, which says nothing.
        refreshVisibility()
        guard runs(sessionId) else { return false }
        return visible.contains(sessionId) || !(widget || sessions[sessionId]?.wasShown == true)
    }

    // MARK: - Background tasks

    /// What runs an App now, for a background task or a glance action.
    public enum Engine {
        /// The App does not run: the work needs an engine of its own.
        case none
        /// The App starts now.
        case starting
        /// The sessions ended.
        case ended
        /// The App runs, on screen or off: it does the work itself.
        case open(AppSessionRunner)
    }

    /// What runs the App now. A session that is past the
    /// background minutes ends first: iOS may have suspended the app, and
    /// the timer with it.
    public func engine(for appId: String) -> Engine {
        guard !stopped else { return .ended }
        refreshVisibility(returning: !appActive)
        let key = "\(appId)\napp"
        if opening[key] != nil { return .starting }
        return byKey[key].flatMap { sessions[$0] }.map { .open($0.runner) } ?? .none
    }

    /// Returns once the App that starts now runs or failed to, or when the
    /// task is cancelled.
    public func started(_ appId: String) async {
        let key = "\(appId)\napp"
        guard let start = opening[key] else { return }
        let (ended, end) = AsyncStream.makeStream(of: Void.self)
        Task {
            _ = await start.value
            // As `open` does, whichever of the two comes first.
            if opening[key] == start { opening[key] = nil }
            end.finish()
        }
        for await _ in ended {}
    }

    // MARK: - Surfaces

    /// A `HatchAppSurface` got its `viewId`: an `apps.attach` waiting for
    /// it shows its session there now.
    public func register(_ slot: AppSurfaceSlot, viewId: String) {
        // A surface whose view id changed no longer answers to the old one.
        slots = slots.filter { $0.value.slot != nil && $0.value.slot !== slot }
        slots[viewId] = WeakSlot(slot)
        for waiter in waiting.removeValue(forKey: viewId) ?? [] {
            guard sessions[waiter.sessionId] != nil else {
                waiter.answer.resume(returning: false)
                continue
            }
            show(waiter.sessionId, in: slot)
            waiter.answer.resume(returning: true)
        }
    }

    private func show(_ sessionId: String, in slot: AppSurfaceSlot) {
        guard let session = sessions[sessionId] else { return }
        slot.show(session.runner)
        refreshVisibility()
    }

    // MARK: - Ends

    /// A runner ended: its session ends, or the open still starting it
    /// hears of it when the launch returns.
    private func ended(_ sessionId: String, reason: String) {
        if starting.contains(sessionId) {
            endedWhileStarting[sessionId] = reason
        } else {
            end(sessionId, reason: reason)
        }
    }

    /// Ends one session; `reason` nil when the UI closed it.
    public func end(_ sessionId: String, reason: String?) {
        guard let session = sessions.removeValue(forKey: sessionId) else { return }
        byKey[session.key] = nil
        visible.remove(sessionId)
        if !session.widget { ledger.stop(session.key) }
        session.runner.stop()
        answerWaiting(for: sessionId)
        if let reason { closed(sessionId, reason) }
        refreshVisibility()
    }

    /// Ends the sessions whose package `revoked` refuses now: a revoked
    /// package must not keep the user's session. The UI offers to open the
    /// App again, and that open says why it is refused. An App that opens
    /// meanwhile is asked about before it becomes a session.
    public func endRevoked(_ revoked: @escaping (RunningPackage) async -> Bool) async {
        revocations += 1
        refuses = revoked
        for (id, session) in sessions {
            guard let package = session.runner.package, await revoked(package) else { continue }
            // One that ended meanwhile changes nothing: ids are not reused.
            end(id, reason: Reason.closed)
        }
    }

    /// Whether a revocation that came after the `before`th refuses what
    /// `runner` runs: its package may have opened first.
    private func isRevoked(_ runner: AppSessionRunner, since before: Int) async -> Bool {
        guard let package = runner.package else { return false }
        var asked = before
        while asked != revocations {
            asked = revocations
            if await refuses(package) { return true }
        }
        return false
    }

    /// Ends every session (`signed_out` when the engine stops or the user
    /// signs out); no session starts afterwards. A start under way is
    /// cancelled, and one that finishes anyway is stopped.
    public func endAll(reason: String) {
        stopped = true
        timer?.cancel()
        timer = nil
        for started in opening.values { started.cancel() }
        opening = [:]
        restarting = [:]
        for id in Array(sessions.keys) { end(id, reason: reason) }
        for (_, waiters) in waiting {
            for waiter in waiters { waiter.answer.resume(returning: false) }
        }
        waiting = [:]
    }

    private func answerWaiting(for sessionId: String) {
        for (viewId, waiters) in waiting {
            let (gone, kept) = (waiters.filter { $0.sessionId == sessionId }, waiters.filter { $0.sessionId != sessionId })
            for waiter in gone { waiter.answer.resume(returning: false) }
            waiting[viewId] = kept.isEmpty ? nil : kept
        }
    }

    // MARK: - Themes, visibility and background time

    /// The Apps that are drawn in a theme now.
    public var nativeApps: Set<String> {
        Set(sessions.values.filter { $0.runner.package != nil }.compactMap(\.appId))
    }

    /// The theme of an App changed: its page and its widgets hear of it.
    func themeChanged(_ appId: String, _ theme: NativeTheme) {
        for session in sessions.values where session.appId == appId { session.runner.theme(theme) }
    }

    public func setAppActive(_ active: Bool) {
        let returning = active && !appActive
        appActive = active
        refreshVisibility(returning: returning)
    }

    public func setBackgroundMinutes(_ minutes: Int) {
        ledger.setBackgroundMinutes(minutes)
        refreshVisibility()
    }

    /// Which sessions the user sees: told to them, counted for the limit,
    /// and the background time of the rest. Checked again on every change
    /// the host hears of, and at least every 30 seconds while a session
    /// runs (a surface hidden inside the UI says nothing).
    public func refreshVisibility() {
        refreshVisibility(returning: false)
    }

    /// `returning`: the app is active again after the background, where iOS
    /// may have suspended it. Its timer did not run then, so sessions that
    /// waited past the background minutes end before any is shown again.
    /// Otherwise what is on screen now is read first: a session the user
    /// went back to inside the UI (which says nothing) is not overdue.
    private func refreshVisibility(returning: Bool) {
        guard !stopped else { return }
        let at = now()
        if returning { endOverdue(at) }
        guard !stopped else { return }
        let shown = appActive ? Set(sessions.values.filter { $0.runner.isOnScreen }.map(\.id)) : []
        for session in sessions.values where shown.contains(session.id) != visible.contains(session.id) {
            session.runner.visibilityChanged(shown.contains(session.id))
        }
        visible = shown
        for id in shown { sessions[id]?.wasShown = true }
        ledger.setVisible(
            Set(shown.compactMap { id in sessions[id].flatMap { $0.widget ? nil : $0.key } }), now: at)
        if !returning { endOverdue(at) }
        guard !stopped else { return }
        let nextDue = stays ? nil : ledger.stopWaiting(now: at).nextDue
        timer?.cancel()
        timer = nil
        guard !sessions.isEmpty else { return }
        var wait: TimeInterval = 30
        if let nextDue {
            let left = at.duration(to: nextDue).components
            wait = min(wait, max(0.5, Double(left.seconds) + Double(left.attoseconds) / 1e18))
        }
        let sleep = sleep
        timer = Task { [weak self] in
            do { try await sleep(wait) } catch { return }
            self?.refreshVisibility()
        }
    }

    private func endOverdue(_ at: ContinuousClock.Instant) {
        guard !stays else { return }
        for key in ledger.stopWaiting(now: at).stopped {
            if let id = byKey[key] { end(id, reason: Reason.closed) }
        }
    }
}
