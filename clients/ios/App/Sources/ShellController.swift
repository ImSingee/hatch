import CryptoKit
import HatchAppCore
import HatchShellCore
import NativeShell
import Network
import OSLog
import SafariServices
import UIKit

/// The app's one screen: the engine that runs the platform UI, for the
/// instance picker or for one signed-in instance. Switching stops the engine
/// and starts the right one ("One instance per engine").
@MainActor
final class ShellController: UIViewController, InstanceHostDelegate, ShellServices, PushOpening {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "shell")
    private static let foldLog = Logger(subsystem: "app.hatch.mobile", category: "window")

    private let transport = URLSessionTransport()
    private let client: InstanceClient
    private let instances: InstanceHost
    private var engine: PlatformEngine?
    /// The role asked for last: a start waits until the call that asked has
    /// its answer, and only the newest one runs.
    private var pending: HostContract.Role?
    /// Counts starts: a start that waits for its package runs only if no
    /// newer one began meanwhile.
    private var starts = 0
    private let failure = UILabel()
    /// Where the display folds across the engines: laid out as they are,
    /// behind them (`window.changed`).
    private let folds = FoldProbe()
    /// What the running engine hears of the folds.
    private var foldReports = WindowFolds.Reporter()
    /// The central server's announcements, for every engine; nil in a build
    /// without one.
    private var announcements: AnnouncementFeed?
    /// Where each instance's files are kept.
    private let directories: InstanceDirectories
    private var packages: PlatformUiPackages?
    private var trusts: [String: InstanceTrust] = [:]
    /// Each instance's native App packages, opened in its one trust store.
    private var appPackages: [String: AppPackages] = [:]
    /// When the running instance's engine checks its package and trust.
    private var schedule: RefreshSchedule?
    private let network = NWPathMonitor()
    private var online = true
    private let pushDevice = PushDevice()
    private lazy var push = PushRegistrar(platform: pushDevice)
    /// What `push.get` or `push.set` answered last per instance: a change
    /// made in the system settings meanwhile goes as `push.changed`.
    private var pushStates: [String: [String: Any]] = [:]
    /// Counts each instance's push changes, so a read that began before a
    /// change never replaces what the change left.
    private var pushRevisions: [String: Int] = [:]
    /// Sessions being signed out: push is not turned on under them again.
    private var closingSessions: Set<String> = []
    /// The role started last: the engine shown, or the one starting while
    /// its package is chosen.
    private var started: HostContract.Role?
    /// The link or push waiting for a signed-in engine to listen.
    private let opens = PendingOpens()
    /// An alert waiting for this screen to be in a window.
    private var waitingAlert: UIAlertController?
    private lazy var downloads = Downloads(
        staging: FileManager.default.temporaryDirectory.appendingPathComponent("Downloads", isDirectory: true),
        screen: { [unowned self] in topmost })
    #if DEBUG
        private static let loopbackHTTP = true
    #else
        private static let loopbackHTTP = false
    #endif

    init() {
        client = InstanceClient(transport: transport)
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        directories = InstanceDirectories(support: support, caches: caches)
        instances = InstanceHost(
            storage: KeychainStorage(directory: support.appendingPathComponent("Instances", isDirectory: true)),
            client: client, allowLoopbackHTTP: Self.loopbackHTTP)
        super.init(nibName: nil, bundle: nil)
        instances.delegate = self
        carryOverExpoInstances()
        // What a run that stopped was downloading goes.
        _ = downloads
        announcements = makeAnnouncements(support)
        // What a sign-out moved aside and did not delete (the app stopped
        // first, or the deletion failed): only those, so it runs beside the
        // first screen.
        let directories = directories
        Task.detached(priority: .utility) {
            let files = FileManager.default
            let instances = (try? files.contentsOfDirectory(atPath: directories.instancesRoot.path)) ?? []
            for name in instances { AppStorage.deleteForgotten(directories.instancesRoot.appendingPathComponent(name)) }
            let apps = directories.caches.appendingPathComponent("Apps", isDirectory: true)
            for name in (try? files.contentsOfDirectory(atPath: apps.path)) ?? [] {
                Self.deleteForgottenCaches(apps.appendingPathComponent(name, isDirectory: true))
            }
        }
        // A sign-out the app stopped in: its instance has no session (the
        // picker shows it signed out), and it ends now.
        for origin in instances.interruptedSignOuts {
            Task { [weak self] in
                await self?.instances.signOut(origin: origin) { moveAside in
                    if moveAside { self?.appsSignedOut(origin) }
                }
            }
        }
        if let grant = BuiltInPlatformUI.grant.flatMap({ try? StrictJSON.read($0) }),
            let hostGrant = try? PlatformUiGrant(reading: grant)
        {
            let directories = directories
            packages = PlatformUiPackages(
                directory: { directories.platformUiPackages($0) },
                trust: { [unowned self] in self.trust(for: $0) }, hostGrant: hostGrant,
                hostMajors: HostContract.major...HostContract.major, hostBuild: BuiltInPlatformUI.digest)
        } else {
            Self.log.error("the built-in grant is unreadable: instances' packages are not used")
        }
        network.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied
            DispatchQueue.main.async { self?.networkChanged(online: online) }
        }
        network.start(queue: .global(qos: .utility))
    }

    /// A Release build that replaced the Expo app lists the instances that
    /// app knew, once: the user signs in again without typing an address.
    /// Before the picker first reads the list, and before the app deletes
    /// the Expo app's own. A launch that cannot read or keep them (the
    /// device is locked) leaves it to the next one.
    private func carryOverExpoInstances() {
        #if !DEBUG
            let defaults = UserDefaults.standard
            guard !defaults.bool(forKey: Self.expoInstancesDone), UIApplication.shared.isProtectedDataAvailable
            else { return }
            do {
                if instances.carryOver(try ExpoSessions.origins(keychain: SecurityKeychain())) {
                    defaults.set(true, forKey: Self.expoInstancesDone)
                }
            } catch {
                Self.log.error("cannot read the Expo app's instances: \(String(describing: error), privacy: .public)")
            }
        #endif
    }

    /// Set once the Expo app's instances are in the list.
    static let expoInstancesDone = "expoInstancesCarriedOver"

    /// The feed of the central server this build names, if any. Its record
    /// is the app's, not an instance's: removing one keeps it.
    private func makeAnnouncements(_ support: URL) -> AnnouncementFeed? {
        func setting(_ key: String) -> String { Bundle.main.infoDictionary?[key] as? String ?? "" }
        guard
            let server = CentralServer(
                url: setting("HatchCentralServerUrl"),
                keys: setting("HatchCentralServerKeys").split(separator: " ").map(String.init),
                allowLoopbackHTTP: Self.loopbackHTTP)
        else { return nil }
        let feed = AnnouncementFeed(
            server: server,
            client: AnnouncementClient(
                name: "ios", version: setting("CFBundleShortVersionString"), build: setting("CFBundleVersion"),
                channel: setting("HatchReleaseChannel"), osVersion: UIDevice.current.systemVersion),
            transport: transport,
            store: FileAnnouncementStore(file: support.appendingPathComponent("Announcements/record.json")))
        feed.onChange = { [weak self] payload in
            self?.engine?.send(HostContract.Event.announcementsChanged.rawValue, payload)
        }
        feed.onFailure = { Self.log.error("announcements: \($0, privacy: .public)") }
        return feed
    }

    /// The instance's one trust store, shared by everything started for it.
    private func trust(for origin: String) -> InstanceTrust {
        if let trust = trusts[origin] { return trust }
        let trust = InstanceTrust(
            directory: directories.instance(origin), makeStore: { try NshStore(directory: $0) })
        // An App's open can apply a revocation of the platform UI package
        // that runs: the store on this device is asked at once (the instance
        // may not answer now), and the instance's check runs at once too.
        trust.revoking = { [weak self] revocations in
            guard let self, let engine = self.engine, case .signedIn(origin) = engine.role else { return }
            if let apps = engine.apps {
                let packages = self.appPackages(for: origin)
                Task { await apps.endRevoked { await packages.revoked($0, revocations: revocations) } }
            }
            if let packages = self.packages, let running = engine.running {
                Task { [weak self, weak engine] in
                    // A sign-out under way (it ends the engine itself) or
                    // ended meanwhile: nothing to restart.
                    guard await packages.revokedHere(origin, running: running, revocations: revocations),
                        let self, let engine, self.engine === engine,
                        self.instances.session(for: origin) != nil
                    else { return }
                    Self.log.notice("platform UI package revoked on this device")
                    self.start(engine.role)
                }
            }
            self.schedule?.recheck()
        }
        trusts[origin] = trust
        return trust
    }

    private func appPackages(for origin: String) -> AppPackages {
        if let packages = appPackages[origin] { return packages }
        let packages = AppPackages(
            directory: directories.apps(origin).appendingPathComponent("packages", isDirectory: true),
            trust: trust(for: origin))
        appPackages[origin] = packages
        return packages
    }

    /// What starts the App sessions of `origin`'s engine, with the session
    /// it starts with.
    private func launcher(for role: HostContract.Role) -> AppLauncher? {
        guard case .signedIn(let origin) = role, let url = URL(string: origin),
            let session = instances.session(for: origin)
        else { return nil }
        let token = session.token
        // Each account keeps its own App storage, and NSH its own caches
        // (images an App loaded with the account's session).
        let account = SHA256.hash(data: Data(session.user.id.utf8)).map { String(format: "%02x", $0) }.joined()
        return AppLauncher(
            origin: origin, url: url, token: token, transport: transport, packages: appPackages(for: origin),
            accountDirectory: AppStorage.accountDirectory(directories.instance(origin), accountKey: account),
            cacheRoot: directories.apps(origin).appendingPathComponent("engine/\(account)", isDirectory: true),
            unauthorized: { [weak self] in self?.refused(origin, token: token) },
            openLink: { [weak self] url in self?.openURL(url) ?? false }, downloads: downloads)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0xED / 255, green: 0xEB / 255, blue: 0xE6 / 255, alpha: 1)
        folds.translatesAutoresizingMaskIntoConstraints = false
        view.insertSubview(folds, at: 0)
        NSLayoutConstraint.activate([
            folds.topAnchor.constraint(equalTo: view.topAnchor),
            folds.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            folds.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            folds.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        // An engine hears of a change once it listens; until then `hello`
        // gives it the folds as they are.
        folds.onRead = { [weak self] regions in
            guard let self else { return }
            let (changed, send) = self.foldReports.read(regions)
            guard changed else { return }
            self.logFolds()
            if let send, let engine = self.engine {
                engine.send(HostContract.Event.windowChanged.rawValue, send)
            }
        }
        failure.numberOfLines = 0
        failure.textAlignment = .center
        failure.textColor = .secondaryLabel
        failure.isHidden = true
        failure.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(failure)
        NSLayoutConstraint.activate([
            failure.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            failure.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            failure.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
        ])
    }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        // An engine runs while its view is in a window.
        if starts == 0 {
            start(instances.launchRole)
            announcements?.setActive(true)
            refreshPush(token: nil)
            PushTokens.shared.changed = { [weak self] token in self?.refreshPush(token: token) }
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if let alert = waitingAlert {
            waitingAlert = nil
            topmost.present(alert, animated: true)
        }
    }

    /// The status bar lies on the platform UI's background, under an App or
    /// a page too: its text goes by the theme, not by the device's
    /// appearance. Light until an engine read a dark theme.
    private var isDark = false {
        didSet { if isDark != oldValue { setNeedsStatusBarAppearanceUpdate() } }
    }
    override var preferredStatusBarStyle: UIStatusBarStyle { isDark ? .lightContent : .darkContent }
    override var prefersStatusBarHidden: Bool { NshAppView.prefersStatusBarHidden }

    // MARK: - Engines

    /// Stops the engine and starts `role`'s: for a signed-in instance, the
    /// instance's package if one on this device passes every check, else the
    /// built-in copy. The network is not waited for.
    private func start(_ role: HostContract.Role) {
        started = role
        starts += 1
        let start = starts
        stopEngine()
        if role == .picker { forgetLanguage() }
        guard case .signedIn(let origin) = role, let packages else { return run(role, .builtIn) }
        Task {
            let choice = await packages.choose(origin)
            guard start == starts else { return }
            run(role, choice)
        }
    }

    /// The language the last user chose is kept while someone is signed in
    /// to a saved instance; the next user's screens follow the device.
    private func forgetLanguage() {
        if !instances.anySignedIn { HostText.language = nil }
    }

    private func stopEngine() {
        schedule?.stop()
        schedule = nil
        engine?.stop()
        engine = nil
        // The next engine is light until it read a dark theme.
        isDark = false
        foldReports.engineStopped()
        announcements?.engineStopped()
    }

    /// What a device reports, for telling a layout problem from a probe
    /// problem without a debugger.
    private func logFolds() {
        let size = "\(Int(folds.bounds.width))x\(Int(folds.bounds.height))"
        let read = (foldReports.folds ?? []).map {
            "\($0.x),\($0.y) \($0.width)x\($0.height)\($0.halfOpened ? " halfOpened" : "")"
        }.joined(separator: "; ")
        Self.foldLog.notice("folds in \(size, privacy: .public): \(read, privacy: .public)")
    }

    private func run(_ role: HostContract.Role, _ choice: PlatformUiChoice) {
        let next = PlatformEngine(
            role: role, instances: instances, client: client, services: self, directories: directories,
            launcher: launcher(for: role), announcements: announcements != nil)
        next.view.translatesAutoresizingMaskIntoConstraints = false
        view.insertSubview(next.view, aboveSubview: folds)
        NSLayoutConstraint.activate([
            next.view.topAnchor.constraint(equalTo: view.topAnchor),
            next.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            next.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            next.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        engine = next
        next.onHello = { [weak self, weak next] in
            guard let self, let next, self.engine === next else { return }
            next.send(HostContract.Event.windowChanged.rawValue, self.foldReports.hello())
            if let payload = self.announcements?.hello() {
                next.send(HostContract.Event.announcementsChanged.rawValue, payload)
            }
            self.deliverOpen()
        }
        do {
            try next.load(choice) { [weak self, weak next] in
                guard let self, let next, self.engine === next, case .signedIn(let origin) = role,
                    let running = next.running
                else { return }
                self.packages?.refuse(origin, sha256: running.sha256)
                self.start(role)
            }
            failure.isHidden = true
        } catch {
            Self.log.error("cannot start the platform UI: \(String(describing: error), privacy: .public)")
            next.stop()
            engine = nil
            if case .signedIn(let origin) = role {
                // Nothing here is the package's fault (the host's storage or
                // grant): the built-in copy, then the picker.
                if case .instance = choice { return run(role, .builtIn) }
                instances.couldNotStart(origin)
                start(.picker)
                return couldNotOpen(origin, because: error)
            }
            failure.text = HostText.couldNotStart.text()
            failure.isHidden = false
        }
        if case .signedIn(let origin) = role { watch(origin, role: role, engine: next) }
        setNeedsStatusBarAppearanceUpdate()
    }

    /// Checks the instance's package and trust in the background while its
    /// engine runs: a newer package runs from the next start; a revocation
    /// of the package that runs restarts the engine at once.
    private func watch(_ origin: String, role: HostContract.Role, engine: PlatformEngine) {
        guard let packages, let url = URL(string: origin) else { return }
        let transport = transport
        let schedule = RefreshSchedule(check: { [weak self, weak engine] in
            guard let self, let engine, self.engine === engine,
                let token = self.instances.session(for: origin)?.token
            else { return true }
            let source = InstancePackageSource(origin: url, token: token, transport: transport)
            do {
                let found = try await packages.refresh(origin, source: source, running: engine.running)
                Self.log.notice("platform UI package check: \(String(describing: found), privacy: .public)")
                if found == .revoked, self.engine === engine { self.start(role) }
                return true
            } catch is CancellationError {
                // The engine stopped during the check.
                return true
            } catch {
                Self.log.notice("platform UI package check failed: \(String(describing: error), privacy: .public)")
                return false
            }
        })
        self.schedule = schedule
        schedule.now()
    }

    private func networkChanged(online: Bool) {
        defer { self.online = online }
        if online && !self.online { schedule?.now() }
    }

    /// The app is back in front: the session may have ended meanwhile, and
    /// the theme may have changed.
    func enteredBackground() {
        announcements?.setActive(false)
    }

    func enteredForeground() {
        announcements?.setActive(true)
        schedule?.now()
        guard let engine else { return }
        let host = engine.host!
        host.refreshTheme()
        Task { await host.checkSession() }
        Task { await self.pushMayHaveChanged(engine) }
    }

    // MARK: - Links and opened pushes

    /// The instance the app shows: the one started last (its engine may
    /// still be starting), or before the first start the one it starts
    /// with.
    private var shownInstance: String? {
        let role = pending ?? started ?? instances.launchRole
        if case .signedIn(let origin) = role { return origin }
        return nil
    }

    /// Opens a `hatch:` link the system or a web App handed the app (this
    /// build's own scheme in a development build). False for any other URL;
    /// a malformed link opens nothing, and is not handed on.
    @discardableResult
    func openURL(_ url: URL) -> Bool {
        var text = url.absoluteString
        #if DEBUG
            if let scheme = Bundle.main.object(forInfoDictionaryKey: "HatchUrlScheme") as? String, scheme != "hatch",
                text.lowercased().hasPrefix("\(scheme):")
            {
                text = "hatch:" + text.dropFirst(scheme.count + 1)
            }
        #endif
        guard HatchLinks.isLink(text) else { return false }
        guard let link = HatchLinks.parse(text, allowLoopbackHTTP: Self.loopbackHTTP) else {
            Self.log.notice("ignored a link this app cannot open")
            return true
        }
        open(.link(path: link.path), instance: link.instance, trusted: false)
        return true
    }

    /// Sends `open` to the engine of the instance it names (nil: the one
    /// shown), once that engine listens: as `deliveryPlan` decides, after
    /// the user agreed to leave the instance shown when `confirm`.
    func open(_ open: HostOpen, instance: String?, trusted: Bool) {
        let plan = OpenPlan.of(
            instance: instance, trusted: trusted, shown: shownInstance,
            signedIn: { [instances] in instances.session(for: $0) != nil })
        switch plan {
        case .deliver(let origin):
            opens.put(open, for: origin)
            deliverOpen()
        case .hold:
            opens.put(open, for: nil)
            deliverOpen()
        case .switchTo(let origin, let confirm):
            guard confirm else { return switchTo(origin, with: open) }
            let alert = UIAlertController(
                title: HostText.openOnTitle.text(Self.name(origin)),
                message: (open.isPush ? HostText.openOnPush : .openOnLink).text(), preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: HostText.cancel.text(), style: .cancel))
            alert.addAction(
                UIAlertAction(title: HostText.open.text(), style: .default) { [weak self] _ in self?.switchTo(origin, with: open) })
            present(alert)
        case .unavailable(let origin):
            let alert = UIAlertController(
                title: HostText.notSignedInTitle.text(Self.name(origin)),
                message: HostText.notSignedInMessage.text(), preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: HostText.ok.text(), style: .default))
            present(alert)
        }
    }

    private func switchTo(_ origin: String, with open: HostOpen) {
        opens.put(open, for: origin)
        if shownInstance == origin { return deliverOpen() }
        _ = instances.select(origin)
    }

    /// Hands the waiting open to the running engine if it is the one it
    /// waits for and it listens.
    private func deliverOpen() {
        // An engine about to be replaced never takes it: the next one does.
        guard pending == nil, let engine, engine.listening, case .signedIn(let origin) = engine.role,
            let open = opens.take(for: origin)
        else { return }
        let event = open.event
        engine.send(event.name, event.data)
    }

    func openOutside(_ url: URL) async -> Bool {
        await UIApplication.shared.open(url)
    }

    /// The instance as the picker names it: host and port.
    private static func name(_ origin: String) -> String {
        origin.components(separatedBy: "://").last ?? origin
    }

    private func present(_ alert: UIAlertController) {
        guard view.window != nil else {
            waitingAlert = alert
            return
        }
        topmost.present(alert, animated: true)
    }

    // MARK: - Push

    private func pushAccount(_ origin: String, token: String) -> PushAccount? {
        guard let url = URL(string: origin) else { return nil }
        return PlatformPushAccount(origin: url, token: token, transport: transport)
    }

    /// Sends this device's token again to every instance it gets pushes
    /// from (a launch, or a new token).
    private func refreshPush(token: String?) {
        for origin in instances.origins {
            guard let session = instances.session(for: origin), pushDevice.record(for: origin) != nil,
                let account = pushAccount(origin, token: session.token)
            else { continue }
            Task { await push.refresh(origin, account: account, token: token) }
        }
    }

    /// The user may have turned notifications off or on in the system
    /// settings while away.
    private func pushMayHaveChanged(_ engine: PlatformEngine) async {
        guard case .signedIn(let origin) = engine.role, let previous = pushStates[origin] else { return }
        let revision = pushRevisions[origin, default: 0]
        let state = await push.state(origin)
        let answer: [String: Any] = ["enabled": state.enabled, "permission": state.permission.rawValue]
        guard self.engine === engine, pushRevisions[origin, default: 0] == revision,
            !NSDictionary(dictionary: previous).isEqual(to: answer)
        else { return }
        pushStates[origin] = answer
        engine.send(HostContract.Event.pushChanged.rawValue, answer)
    }

    func pushState(_ origin: String) async -> [String: Any] {
        let revision = pushRevisions[origin, default: 0]
        let state = await push.state(origin)
        let answer: [String: Any] = ["enabled": state.enabled, "permission": state.permission.rawValue]
        if pushRevisions[origin, default: 0] == revision { pushStates[origin] = answer }
        return answer
    }

    func pushSet(_ origin: String, enabled: Bool) async -> [String: Any] {
        guard let session = instances.session(for: origin), let account = pushAccount(origin, token: session.token)
        else { return PushSetResult.failed(code: "unavailable", message: "Not signed in.").answer }
        if enabled, closingSessions.contains(session.token) {
            return PushSetResult.failed(code: "registration_failed", message: "This session is signing out.").answer
        }
        pushRevisions[origin, default: 0] += 1
        let result =
            enabled ? await push.enable(origin, account: account) : await push.turnOff(origin, account: account)
        pushRevisions[origin, default: 0] += 1
        let revision = pushRevisions[origin, default: 0]
        let state: [String: Any]
        if case .state = result {
            state = result.answer
            pushStates[origin] = state
        } else {
            pushStates[origin] = nil
            state = await pushState(origin)
        }
        // The UI waits two minutes for the answer; the user may take longer
        // over the system's prompt. The state goes as `push.changed` too, so
        // a UI that stopped waiting shows what the set left, unless a later
        // set or sign-out changed it while this read it.
        if pushRevisions[origin, default: 0] == revision, let engine, case .signedIn(origin) = engine.role {
            engine.send(HostContract.Event.pushChanged.rawValue, state)
        }
        return result.answer
    }

    func pushOpenSettings() async -> Bool {
        guard let url = URL(string: UIApplication.openNotificationSettingsURLString) else { return false }
        return await UIApplication.shared.open(url)
    }

    func notificationsDeleted(_ ids: Set<String>, from origin: String) {
        PushController.shared.removeDelivered(for: origin, ids: ids)
    }

    // MARK: - InstanceHostDelegate

    func instanceHost(start role: HostContract.Role) {
        // After the call that asked has its answer, and on a later turn, so
        // the engine that asked receives it before it stops.
        pending = role
        CallScope.afterReply { [weak self] in
            DispatchQueue.main.async { [weak self] in
                guard let self, let role = self.pending else { return }
                self.pending = nil
                self.start(role)
            }
        }
    }

    func instanceHost(signInEnded attemptId: String, outcome: String) {
        // One that failed may have dropped the session it was to replace.
        forgetLanguage()
        engine?.host.signInEnded(attemptId, outcome: outcome)
    }

    func instanceHost(willSignOut origin: String, token: String?) async {
        downloads.stopAll(from: origin)
        if let token { closingSessions.insert(token) }
        pushRevisions[origin, default: 0] += 1
        // While the session still works: the instance turns the device off.
        await push.disable(origin, account: token.flatMap { pushAccount(origin, token: $0) })
        pushStates[origin] = nil
        opens.drop(for: origin)
        PushController.shared.removeDelivered(for: origin)
    }

    func instanceHost(signedOut origin: String) {
        forgetLanguage()
        let instance = directories.instance(origin)
        let apps = directories.apps(origin)
        Task.detached(priority: .utility) {
            if !AppStorage.deleteForgotten(instance) {
                Self.log.error("some of what Apps saved for a signed-out account is left until the next launch")
            }
            Self.deleteForgottenCaches(apps)
        }
    }

    func instanceHost(expired origin: String) {
        downloads.stopAll(from: origin)
        forgetLanguage()
        pushStates[origin] = nil
        opens.drop(for: origin)
        PushController.shared.removeDelivered(for: origin)
        Task { await push.disable(origin, account: nil) }
    }

    func instanceHost(replaced origin: String) {
        downloads.stopAll(from: origin)
        pushRevisions[origin, default: 0] += 1
        pushStates[origin] = nil
        opens.drop(for: origin)
        PushController.shared.removeDelivered(for: origin)
        Task { await push.disable(origin, account: nil) }
    }

    func instanceHost(removed origin: String) async {
        await push.disable(origin, account: nil)
        // Its engine stopped already; a check it began stops at its next
        // step, and the store is removed once no caller uses it. Then
        // nothing writes there again, and the files go now.
        await packages?.remove(origin)
        if let apps = appPackages[origin] {
            await apps.remove()
            if appPackages[origin] === apps { appPackages[origin] = nil }
        }
        if let trust = trusts[origin] {
            await trust.remove()
            if trusts[origin] === trust { trusts[origin] = nil }
        }
        for directory in directories.all(origin) { try? FileManager.default.removeItem(at: directory) }
    }

    // MARK: - ShellServices

    func open(_ url: URL, inApp: Bool) async -> Bool {
        if inApp {
            let browser = SFSafariViewController(url: url)
            browser.dismissButtonStyle = .close
            topmost.present(browser, animated: true)
            return true
        }
        return await UIApplication.shared.open(url)
    }

    func download(_ url: URL, from origin: String, token: String) -> Bool {
        downloads.fetch(url, from: origin, token: token) { [weak self] in self?.refused(origin, token: token) }
    }

    /// An App's call or open, or a download, was refused the session's
    /// `token`: asks `origin` whether the session ended.
    private func refused(_ origin: String, token: String) {
        guard let engine, engine.role == .signedIn(origin: origin) else { return }
        engine.host.refused(token: token)
    }

    /// Tells the user, over the picker, why the instance did not open.
    private func couldNotOpen(_ origin: String, because error: Error) {
        // The instance as the picker and the sign-out name it: host and port.
        let alert = UIAlertController(
            title: HostText.couldNotOpenTitle.text(Self.name(origin)),
            message: HostText.couldNotOpenMessage.text(error.localizedDescription), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: HostText.ok.text(), style: .default))
        // After the picker's own start, on a later turn.
        DispatchQueue.main.async { [weak self] in self?.topmost.present(alert, animated: true) }
    }

    func showLicenses() -> Bool {
        guard let notices = NoticesController.load() else { return false }
        let navigation = UINavigationController(rootViewController: notices)
        topmost.present(navigation, animated: true)
        return true
    }

    /// Moves what every account's Apps saved for the instance, and NSH's
    /// caches for them, out of reach in a rename each: the UI waits for the
    /// sign-out, so the deletion comes after it (`instanceHost(signedOut:)`).
    func appsSignedOut(_ origin: String) {
        // Each account has its own storage, so another account never finds
        // it even if this fails.
        if !AppStorage.moveAside(directories.instance(origin)) {
            Self.log.error("could not move aside what Apps saved for a signed-out account")
        }
        let engine = directories.apps(origin).appendingPathComponent("engine", isDirectory: true)
        if FileManager.default.fileExists(atPath: engine.path) {
            let aside = directories.apps(origin).appendingPathComponent(
                "\(Self.forgottenCaches)\(UUID().uuidString)", isDirectory: true)
            if (try? FileManager.default.moveItem(at: engine, to: aside)) == nil {
                try? FileManager.default.removeItem(at: engine)
            }
        }
    }

    nonisolated private static let forgottenCaches = "engine-forgotten-"

    /// Deletes the App caches sign-outs moved aside in `appsDirectory`.
    nonisolated private static func deleteForgottenCaches(_ appsDirectory: URL) {
        let files = FileManager.default
        for name in (try? files.contentsOfDirectory(atPath: appsDirectory.path)) ?? []
        where name.hasPrefix(forgottenCaches) {
            try? files.removeItem(at: appsDirectory.appendingPathComponent(name))
        }
    }

    var language: String? { HostText.language }

    func languageChanged(_ language: String?) {
        HostText.language = language
    }

    func themeRead(isDark: Bool) {
        self.isDark = isDark
    }

    private var topmost: UIViewController {
        var top: UIViewController = self
        while let presented = top.presentedViewController { top = presented }
        return top
    }
}
