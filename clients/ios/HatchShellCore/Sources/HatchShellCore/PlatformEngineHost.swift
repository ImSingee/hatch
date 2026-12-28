import Foundation
import HatchAppCore

/// Where the host sends an engine its events (`NshAppView.send`).
@MainActor
public protocol EngineEvents: AnyObject {
    func send(_ event: String, _ data: Any?)
    /// The UI called `hello` with its contract major (nil if unreadable): it
    /// runs, and it refuses this host unless the host serves that major.
    func helloReceived(contractMajor: Int?)
}

/// What the app does for the platform UI outside the engine.
@MainActor
public protocol ShellServices: AnyObject {
    /// Opens a link the UI may open: in the browser, or in the app.
    func open(_ url: URL, inApp: Bool) async -> Bool
    /// Fetches a file of `origin` with the session's `token`, and lets the
    /// user pick where it is saved; it says itself when that fails.
    func download(_ url: URL, from origin: String, token: String) -> Bool
    /// Shows the open source notices of what the app bundles.
    func showLicenses() -> Bool
    /// Puts `text` on the clipboard, in place of what is there.
    func copy(_ text: String)
    /// The user's language as the instance stores it, nil to follow the
    /// device: kept for the engines after this one (`language`).
    func languageChanged(_ language: String?)
    /// The language `languageChanged` gave last, for `hello`.
    var language: String? { get }
    /// What the status bar lies on, and what shows until the engine draws:
    /// the theme of the App that has the whole screen, else the platform UI's.
    func groundRead(_ ground: ThemeGround)
    /// The account signed out of `origin` and its App sessions ended: what
    /// its Apps saved on this device goes.
    func appsSignedOut(_ origin: String) async
    /// `push.get` for `origin`: `{ enabled, permission }`.
    func pushState(_ origin: String) async -> [String: Any]
    /// `push.set` for `origin`: the new state, or `{ error }`.
    func pushSet(_ origin: String, enabled: Bool) async -> [String: Any]
    /// Opens this app's notification settings.
    func pushOpenSettings() async -> Bool
    /// What the account's user allows the Apps on this device; throws when
    /// that cannot be read.
    func consents(_ account: DeviceAccount) throws -> [NativeConsentEntry]
    /// Takes one back, with what the App kept by it; false when that could
    /// not be written.
    func withdraw(_ account: DeviceAccount, appId: String, capability: String) async -> Bool
    /// The user ends the server of the account's App in `session`.
    func stopServer(_ account: DeviceAccount, session: String)
    /// `origin` no longer has these notifications: their pushes leave
    /// Notification Center.
    func notificationsDeleted(_ ids: Set<String>, from origin: String)
}

/// Answers the `hatch.host.*` calls of one engine of the platform UI, for
/// the role the host started it in and for that engine's whole life
/// (`docs/platform-ui-host.md`). The app registers a handler only for the
/// calls `handled` lists: any other call is one the host does not handle.
@MainActor
public final class PlatformEngineHost {
    /// A refused call: NSH rejects it with this message.
    public struct Refusal: Error, Equatable, CustomStringConvertible {
        public let message: String
        public var description: String { message }
        public init(message: String) { self.message = message }
    }

    /// The optional capabilities this host implements in every build;
    /// `announcements` only in one with a central server, `consents` only
    /// where it offers Apps a capability that needs one, `servers` only to a
    /// UI that shows them.
    public static let implemented: Set<HostContract.Capability> = [
        .urlOpen, .appsOpen, .appsAttach, .appsClose, .widgets, .push, .notificationsDeleted, .sessionSignOut, .theme, .appThemes, .language, .licenses,
        .clipboardWrite, .instances, .instancesChoose, .links, .window, .downloads, .pages, .servers,
    ]

    /// How many notifications one `notifications.deleted` names at most.
    private static let mostDeleted = 100
    /// The longest text `clipboard.write` takes, in bytes.
    static let mostCopied = 262_144
    /// Calls this host does not serve yet: no engine gets them, whatever
    /// its role, and `hello` lists no capability for them.
    public static let notServed: Set<HostContract.Call> = [
        .cameraCapture, .standaloneGet, .standaloneCreate, .standaloneOpen, .standaloneRemove,
        .menuBarGet, .menuBarSet, .menuBarOpenAtLogin, .actionsList, .actionsPin,
    ]

    public let role: HostContract.Role
    /// The check of the session that is out, and the token it asks about.
    private var checking: (token: String, task: Task<Void, Never>)?
    private let instances: InstanceHost
    private let client: InstanceClient
    private weak var events: EngineEvents?
    private weak var services: ShellServices?
    private let hostVersion: String
    private let implemented: Set<HostContract.Capability>
    /// In the app made for one App.
    private let standalone: StandaloneLinks?
    /// The contract minor the UI said in `hello`, nil before it and for one
    /// that said none: what a UI older than this host does not know is held
    /// back by it ("Contract version").
    public private(set) var uiMinor: Int?
    /// The first minor whose UI shows which Apps have a server, and can end
    /// one: under an older one no App may have any.
    static let serversMinor = 23
    public var offersServers: Bool { uiMinor.map { $0 >= Self.serversMinor } ?? false }
    /// False once the engine stopped: its late calls change nothing.
    public private(set) var running = true
    /// The themes of a signed-in engine and its Apps.
    public let themes: EngineThemes?
    /// The App sessions of a signed-in engine, which it opens with
    /// `apps.open`; every one ends when the engine stops.
    public weak var apps: AppSessions? {
        didSet { apps?.themes = themes }
    }

    public init(
        role: HostContract.Role, instances: InstanceHost, client: InstanceClient, events: EngineEvents,
        services: ShellServices, hostVersion: String, announcements: Bool = false, consents: Bool = false,
        standalone: StandaloneLinks? = nil, accountDirectory: URL? = nil
    ) {
        self.standalone = standalone
        self.role = role
        self.instances = instances
        self.client = client
        self.events = events
        self.services = services
        self.hostVersion = hostVersion
        let hatch = Self.implemented.union(announcements ? [.announcements] : []).union(consents ? [.consents] : [])
        implemented = standalone == nil ? hatch : StandaloneApp.capabilities(of: hatch)
        guard case .signedIn(let origin) = role else {
            themes = nil
            return
        }
        let themes = EngineThemes(
            origin: origin, own: standalone?.app.id, client: client, directory: accountDirectory,
            token: { [weak instances] in instances?.session(for: origin)?.token })
        self.themes = themes
        themes.ownRead = { [weak self] theme in
            self?.events?.send(HostContract.Event.theme.rawValue, ["theme": theme.nsh])
        }
        themes.appChanged = { [weak self] appId, theme in self?.apps?.themeChanged(appId, theme) }
        themes.groundRead = { [weak self] ground in self?.services?.groundRead(ground) }
    }

    /// The calls the engine may make: the app registers handlers for these
    /// only, and its grant names no other (`PlatformGrant`).
    public var handled: [HostContract.Call] {
        HostContract.Call.allCases.filter {
            !Self.notServed.contains($0) && !(standalone != nil && StandaloneApp.refused.contains($0))
                && HostContract.allows($0, role: role, implemented: implemented)
        }
    }

    private var origin: String? {
        if case .signedIn(let origin) = role { return origin }
        return nil
    }

    /// The engine's own account, never one a call names.
    private var account: DeviceAccount? {
        guard let origin, let user = instances.session(for: origin)?.user else { return nil }
        return DeviceAccount(origin: origin, user: user.id)
    }

    private static let iso = ISO8601DateFormatter()

    /// Ends the engine's part: nothing it asked for afterwards runs.
    public func stop() {
        running = false
        themes?.stop()
        apps?.endAll(reason: AppSessions.Reason.signedOut)
        if role == .picker { instances.cancelSignIn() }
    }

    /// Starts reading the instance's theme, before the engine asks for it.
    public func start() {
        // An app made for one App starts on the one it had last.
        themes?.tellGround()
        refreshThemes()
    }

    // MARK: - Calls

    /// Answers `call` and hands the answer to `resolve`, or its refusal to
    /// `reject`, before anything the call started that must wait for it
    /// (`CallScope.afterReply`): an engine that asked to be replaced, by
    /// signing out or choosing another instance, gets its answer first.
    public func reply(
        _ call: HostContract.Call, _ data: Any?, resolve: (Any?) -> Void, reject: (String) -> Void
    ) async {
        let scope = CallScope()
        await CallScope.$current.withValue(scope) {
            do {
                resolve(try await answer(call, data))
            } catch {
                reject(String(describing: error))
            }
        }
        scope.finish()
    }

    public func answer(_ call: HostContract.Call, _ data: Any?) async throws -> Any? {
        guard running, handled.contains(call) else { throw Refusal(message: "\(call.rawValue) is not handled here.") }
        let input = data as? [String: Any] ?? [:]
        switch call {
        case .hello:
            let contract = input["contract"] as? [String: Any]
            uiMinor = (contract?["minor"] as? NSNumber)?.intValue
            events?.helloReceived(contractMajor: (contract?["major"] as? NSNumber)?.intValue)
            var hello = HostContract.hello(
                role: role, implemented: offersServers ? implemented : implemented.subtracting([.servers]),
                hostName: "Hatch", hostVersion: hostVersion, language: services?.language)
            if let app = standalone?.app { hello["app"] = app.json }
            return hello
        case .sessionGet:
            return origin.map { instances.sessionAnswer(for: $0) } ?? NSNull()
        case .sessionExpired:
            sessionExpired(input)
            return nil
        case .sessionSignOut:
            return await signOut()
        case .urlOpen:
            return ["opened": try await open(input)]
        case .themeChanged:
            themes?.refresh(apps?.nativeApps ?? [], always: true)
            return nil
        case .themeShown:
            themes?.shows((input["appId"] as? String).flatMap { AppScope.isAppId($0) ? $0 : nil })
            return nil
        case .languageChanged:
            services?.languageChanged(input["language"] as? String)
            return nil
        case .licensesShow:
            return ["opened": services?.showLicenses() ?? false]
        case .clipboardWrite:
            let text = try text(input, "text", max: Self.mostCopied)
            services?.copy(text)
            return ["copied": services != nil]
        case .instancesChoose:
            instances.delegate?.instanceHost(start: .picker)
            return ["opened": true]
        case .instancesList:
            return instances.list()
        case .instancesAdd:
            return await instances.add(try text(input, "origin"))
        case .instancesRemove:
            return await instances.remove(try text(input, "origin"))
        case .instancesSelect:
            return instances.select(try text(input, "origin"))
        case .signInBegin:
            return await instances.beginSignIn(try text(input, "origin"))
        case .signInCancel:
            instances.cancelSignIn(try text(input, "attemptId"))
            return nil
        case .themeGet:
            return ["ok": true, "theme": await themes?.ownTheme()?.nsh ?? NSNull()] as [String: Any]
        case .navSetTitle, .navSetRoute:
            // The platform UI draws its own title and keeps its own route.
            return ["ok": true]
        case .navOpen:
            // The flat envelope every App host call answers with
            // (`docs/app-native-runtime.md`).
            return ["ok": false, "code": "unimplemented", "message": "The platform UI opens Apps itself."]
                as [String: Any]
        case .appsOpen where input["surface"] as? String == "page":
            guard let origin, let path = input["path"] as? String, InstancePages.opens(path, origin: origin) else {
                return AppSessions.answer(AppOpenFailure(AppOpenFailure.notFound, "No page of the instance shows here."))
            }
            guard let apps else {
                return AppSessions.answer(AppOpenFailure.signedOut("No page shows here."))
            }
            return await apps.openPage(path)
        case .appsOpen:
            // An open the host cannot read names no App it has: answered
            // as one, as the UI handles every open's answer.
            guard let request = AppOpenRequest.read(input) else {
                return AppSessions.answer(AppOpenFailure(AppOpenFailure.notFound, "apps.open needs an App id."))
            }
            if let standalone {
                guard request.appId == standalone.app.id else {
                    return AppSessions.answer(AppOpenFailure(AppOpenFailure.notFound, "This app runs one App."))
                }
                if let slug = request.slug { standalone.learned(slug: slug) }
            }
            guard let apps else {
                return AppSessions.answer(AppOpenFailure.signedOut("No App runs here."))
            }
            return await apps.open(request)
        case .appsAttach:
            let sessionId = try text(input, "sessionId")
            let viewId = try text(input, "viewId")
            return ["attached": await apps?.attach(sessionId: sessionId, viewId: viewId) ?? false]
        case .appsClose:
            apps?.close(sessionId: try text(input, "sessionId"), byUser: input["byUser"] as? Bool == true)
            return nil
        case .widgetsUnits:
            let sessionId = try text(input, "sessionId", max: 200)
            guard let units = WidgetUnits.read(input["units"]) else {
                throw Refusal(message: "units must be whole grid units.")
            }
            apps?.widgetUnits(sessionId: sessionId, units: units)
            return nil
        case .widgetsRefresh:
            apps?.widgetRefresh(
                sessionId: try text(input, "sessionId", max: 200), requestId: try text(input, "requestId", max: 200))
            return nil
        case .pushGet:
            guard let origin, let services else { throw Refusal(message: "No session.") }
            return await services.pushState(origin)
        case .pushSet:
            guard let origin, let services else { throw Refusal(message: "No session.") }
            guard let flag = input["enabled"] as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID() else {
                throw Refusal(message: "enabled must be a boolean.")
            }
            let enabled = flag.boolValue
            return await services.pushSet(origin, enabled: enabled)
        case .pushOpenSettings:
            return ["opened": await services?.pushOpenSettings() ?? false]
        case .consentsList:
            guard let account, let services else { throw Refusal(message: "No session.") }
            let entries: [NativeConsentEntry]
            do {
                entries = try services.consents(account)
            } catch {
                throw Refusal(message: "The consents cannot be read.")
            }
            return [
                "consents": entries.map {
                    [
                        "appId": $0.appId, "capability": $0.capability, "params": $0.params,
                        "at": $0.at.map(Self.iso.string(from:)) as Any? ?? NSNull(),
                    ]
                }
            ]
        case .consentsWithdraw:
            let appId = try text(input, "appId")
            let capability = try text(input, "capability")
            guard let account, let services else { throw Refusal(message: "No session.") }
            return ["withdrawn": await services.withdraw(account, appId: appId, capability: capability)]
        case .serversStop:
            let session = try text(input, "sessionId", max: 200)
            guard let account, let services else { throw Refusal(message: "No session.") }
            services.stopServer(account, session: session)
            return nil
        case .notificationsDeleted:
            let ids = (input["notificationIds"] as? [Any])?.compactMap { $0 as? String }
                .prefix(Self.mostDeleted) ?? []
            if let origin, !ids.isEmpty { services?.notificationsDeleted(Set(ids), from: origin) }
            return nil
        case .cameraCapture, .standaloneGet, .standaloneCreate, .standaloneOpen, .standaloneRemove,
            .menuBarGet, .menuBarSet, .menuBarOpenAtLogin, .actionsList, .actionsPin:
            throw Refusal(message: "\(call.rawValue) is not handled here.")
        }
    }

    /// Tells the UI which App sessions other devices can reach now.
    public func serversChanged(_ sessions: [String]) {
        guard running, offersServers, handled.contains(.serversStop) else { return }
        events?.send(
            HostContract.Event.serversChanged.rawValue,
            ["servers": sessions.map { ["sessionId": $0, "reachable": true, "reason": NSNull()] as [String: Any] }])
    }

    private func text(_ input: [String: Any], _ key: String, max: Int = 2048) throws -> String {
        guard let value = input[key] as? String, value.utf8.count <= max else {
            throw Refusal(message: "\(key) must be a string.")
        }
        return value
    }

    /// The UI's report of a refused token: matched by the token, the origin
    /// compared once written the same way.
    private func sessionExpired(_ input: [String: Any]) {
        guard let origin, let token = input["token"] as? String,
            let reported = (input["origin"] as? String).flatMap(InstanceOrigin.normalize), reported == origin
        else { return }
        refused(token: token)
    }

    /// Something was refused the session's `token` with HTTP 401: the
    /// platform UI's request, an App's call or open, a download. An App's
    /// backend or a reverse proxy may have said it, so the instance is
    /// asked; only its own refusal ends the session.
    public func refused(token: String) {
        guard running, let origin, instances.session(for: origin)?.token == token else { return }
        Task { await checkSession() }
    }

    /// `session.signOut`: the App sessions (each with `apps.closed`
    /// `signed_out`), what Apps saved for the instance, the push
    /// registration, the session on the instance, then `session.changed`
    /// with `null`; the picker starts once the UI has the answer.
    private func signOut() async -> Any {
        guard let origin else { return ["signedOut": false] }
        // Inside the sign-out, where no engine gets the session: nothing
        // opens an App or saves for it between the end and the deletion.
        await instances.signOut(origin: origin) { [self] moveAside in
            // Ended already if the engine stopped meanwhile.
            apps?.endAll(reason: AppSessions.Reason.signedOut)
            if moveAside { await services?.appsSignedOut(origin) }
        }
        guard running else { return ["signedOut": true] }
        events?.send(HostContract.Event.sessionChanged.rawValue, NSNull())
        instances.delegate?.instanceHost(start: .picker)
        return ["signedOut": true]
    }

    private func open(_ input: [String: Any]) async throws -> Bool {
        if input["mode"] as? String == "download" {
            guard let origin, let session = instances.session(for: origin),
                let file = DownloadFile.address(input["url"] as? String ?? "", origin: origin)
            else { throw Refusal(message: "This is not a file of the instance.") }
            return services?.download(file, from: origin, token: session.token) ?? false
        }
        guard let text = input["url"] as? String, text.utf8.count <= 8192, let url = URL(string: text),
            let scheme = url.scheme?.lowercased(), ["https", "http", "mailto", "tel"].contains(scheme)
        else { return false }
        let inApp = input["mode"] as? String == "inApp" && (scheme == "https" || scheme == "http")
        return await services?.open(url, inApp: inApp) ?? false
    }

    // MARK: - Themes

    /// Reads the user's theme and that of each App that runs again: this
    /// device hears of no change made elsewhere. What changed is sent to
    /// what is drawn in it.
    public func refreshThemes() {
        guard running else { return }
        themes?.refresh(apps?.nativeApps ?? [], always: false)
    }

    // MARK: - From the host

    /// A sign-in the picker started ended.
    public func signInEnded(_ attemptId: String, outcome: String) {
        guard running, role == .picker else { return }
        events?.send(HostContract.Event.signInEnded.rawValue, ["attemptId": attemptId, "outcome": outcome])
    }

    /// Asks the instance whether the session still stands: when the app
    /// came back to the foreground, and when something was refused its token
    /// (`refused`). A refusal ends it (the picker starts); no answer keeps
    /// it; a renamed user is sent along. Who asks while a check of the same
    /// token is out waits for that one.
    public func checkSession() async {
        guard running, let origin, let token = instances.session(for: origin)?.token else { return }
        if let checking, checking.token == token { return await checking.task.value }
        let task = Task { await check(origin, token: token) }
        checking = (token, task)
        await task.value
        if checking?.token == token { checking = nil }
    }

    private func check(_ origin: String, token: String) async {
        let check = await client.checkSession(origin, token: token)
        guard running, instances.session(for: origin)?.token == token else { return }
        switch check {
        case .refused:
            if instances.expire(origin: origin, token: token) { instances.delegate?.instanceHost(start: .picker) }
        case .user(let user):
            guard instances.session(for: origin)?.user != user else { return }
            instances.update(user: user, for: origin)
            events?.send(HostContract.Event.sessionChanged.rawValue, instances.sessionAnswer(for: origin))
        case .unknown:
            break
        }
    }
}

/// The engine call a task is answering, if any.
@MainActor
public final class CallScope {
    @TaskLocal public static var current: CallScope?
    private var after: [() -> Void] = []
    private var answered = false

    /// Runs `action` once the call being answered has its answer, or now
    /// when no call is being answered (or a task that outlived its call
    /// inherited the scope).
    public static func afterReply(_ action: @escaping () -> Void) {
        guard let scope = current, !scope.answered else { return action() }
        scope.after.append(action)
    }

    fileprivate func finish() {
        answered = true
        let actions = after
        after = []
        for action in actions { action() }
    }
}
