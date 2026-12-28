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
final class ShellController: UIViewController, ShellServices, PushOpening {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "shell")
    private static let foldLog = Logger(subsystem: "app.hatch.mobile", category: "window")

    private let host: HatchHost
    private var transport: HTTPTransport { host.transport }
    private var instances: InstanceHost { host.instances }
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
    private var directories: InstanceDirectories { host.directories }
    private var packages: PlatformUiPackages? { host.packages }
    /// When the running instance's engine checks its package and trust.
    private var schedule: RefreshSchedule?
    private let network = NWPathMonitor()
    private var online = true
    private var push: PushRegistrar { host.push }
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

    init(host: HatchHost) {
        self.host = host
        super.init(nibName: nil, bundle: nil)
        carryOverExpoInstances()
        // What a run that stopped was downloading goes, and what its Apps held.
        _ = downloads
        try? FileManager.default.removeItem(at: NativeDevice.picked)
        try? FileManager.default.removeItem(at: NativeDevice.shared)
        host.shell = self
        announcements = makeAnnouncements()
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
    private func makeAnnouncements() -> AnnouncementFeed? {
        func setting(_ key: String) -> String { Bundle.main.infoDictionary?[key] as? String ?? "" }
        guard
            let server = CentralServer(
                url: setting("HatchCentralServerUrl"),
                keys: setting("HatchCentralServerKeys").split(separator: " ").map(String.init),
                allowLoopbackHTTP: HatchHost.loopbackHTTP)
        else { return nil }
        let feed = AnnouncementFeed(
            server: server,
            client: AnnouncementClient(
                name: "ios", version: setting("CFBundleShortVersionString"), build: setting("CFBundleVersion"),
                channel: setting("HatchReleaseChannel"), osVersion: UIDevice.current.systemVersion),
            transport: transport,
            store: FileAnnouncementStore(file: directories.support.appendingPathComponent("Announcements/record.json")))
        feed.onChange = { [weak self] payload in
            self?.engine?.send(HostContract.Event.announcementsChanged.rawValue, payload)
        }
        feed.onFailure = { Self.log.error("announcements: \($0, privacy: .public)") }
        return feed
    }

    /// An App's open can apply a revocation: the Apps that run a refused
    /// package end. For the platform UI package that runs, the store on this
    /// device is asked at once (the instance may not answer now), and the
    /// instance's check runs at once too.
    func trustRevoked(_ origin: String, revocations: String?, app: @escaping (RunningPackage) async -> Bool) {
        guard let engine, case .signedIn(origin) = engine.role else { return }
        if let apps = engine.apps { Task { await apps.endRevoked(app) } }
        if let packages, let running = engine.running {
            Task { [weak self, weak engine] in
                // A sign-out under way (it ends the engine itself) or ended
                // meanwhile: nothing to restart.
                guard await packages.revokedHere(origin, running: running, revocations: revocations),
                    let self, let engine, self.engine === engine, self.instances.session(for: origin) != nil
                else { return }
                Self.log.notice("platform UI package revoked on this device")
                self.start(engine.role)
            }
        }
        schedule?.recheck()
    }

    /// Asks the user what an App may do on this device.
    private lazy var questions = ConsentQuestions(
        presenter: { [weak self] in self.flatMap { $0.view.window == nil ? nil : $0.topmost } },
        instances: { [host] in host.instances.origins.count }, appName: host.standalone?.iconName ?? "Hatch")

    /// What starts the App sessions of `origin`'s engine, with the session
    /// it starts with.
    private func launcher(for role: HostContract.Role) -> AppLauncher? {
        guard case .signedIn(let origin) = role, let apps = host.apps(origin) else { return nil }
        return AppLauncher(
            apps: apps, transport: transport,
            unauthorized: { [host] in host.refused(origin, token: apps.token) },
            isSignedIn: { [instances] in instances.session(for: origin)?.token == apps.token },
            openLink: { [weak self] url in self?.openURL(url) ?? false }, downloads: downloads,
            offered: { [host] in host.offered },
            glanceActed: { [host] appId in host.glance.appActed(origin, appId) }, tasks: host.tasks,
            media: host.media, taps: host.taps,
            questions: questions, consents: host.consents(apps.account), alarms: host.alarms, health: host.health,
            servers: { [weak self, host] in
                // The UI that shows the App said `hello` long before.
                self?.engine?.host.offersServers == true ? host.servers : nil
            },
            described: { [host] in await host.standing.learned(apps.account, $0) },
            opened: { [host] in host.actions?.opened($0, on: origin) })
    }

    /// The questions of `origin`'s Apps go unanswered.
    func endQuestions(_ origin: String) { questions.end(origin) }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(ground)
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
            host.appeared()
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if let alert = waitingAlert {
            waitingAlert = nil
            topmost.present(alert, animated: true)
        }
    }

    /// What the status bar lies on: the platform UI's background, or that of
    /// the App that has the whole screen. Its text goes by that theme, not by
    /// the device's appearance. The built-in one until an engine read one.
    private var ground = ThemeGround.builtIn {
        didSet {
            guard ground != oldValue else { return }
            viewIfLoaded?.backgroundColor = UIColor(ground)
            setNeedsStatusBarAppearanceUpdate()
        }
    }
    override var preferredStatusBarStyle: UIStatusBarStyle { ground.isDark ? .lightContent : .darkContent }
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
        if role == .picker { host.forgetLanguage() }
        guard case .signedIn(let origin) = role, let packages else { return run(role, .builtIn) }
        Task {
            let choice = await packages.choose(origin)
            guard start == starts else { return }
            run(role, choice)
        }
    }

    private func stopEngine() {
        schedule?.stop()
        schedule = nil
        engine?.stop()
        engine = nil
        ground = .builtIn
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
            role: role, instances: instances, client: host.client, services: self, directories: directories,
            launcher: launcher(for: role), announcements: announcements != nil, consents: !HatchHost.sensitive.isEmpty,
            standalone: host.standalone?.links)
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
            self.host.standalone?.listening(next)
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
            failure.text = HostText.couldNotStart.text(host.standalone?.iconName ?? "Hatch")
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
        host.enteredBackground()
    }

    func enteredForeground() {
        announcements?.setActive(true)
        host.enteredForeground()
        schedule?.now()
        guard let engine else { return }
        let host = engine.host!
        host.refreshThemes()
        Task { await host.checkSession() }
        Task { await self.pushMayHaveChanged(engine) }
    }

    // MARK: - Links and opened pushes

    /// The instance the app shows: the one started last (its engine may
    /// still be starting), or before the first start the one it starts
    /// with.
    var shownInstance: String? {
        let role = pending ?? started ?? instances.launchRole
        if case .signedIn(let origin) = role { return origin }
        return nil
    }

    /// The App sessions of `origin`, when its engine runs.
    func sessions(of origin: String) -> AppSessions? {
        guard let engine, case .signedIn(origin) = engine.role else { return nil }
        return engine.apps
    }

    /// Opens a `hatch:` link the system or a web App handed the app (with
    /// this app's own scheme in a development build and in the app made for
    /// one App). False for any other URL; a malformed link opens nothing, and
    /// is not handed on.
    @discardableResult
    func openURL(_ url: URL) -> Bool {
        var text = url.absoluteString
        if let scheme = Bundle.main.object(forInfoDictionaryKey: "HatchUrlScheme") as? String, scheme != "hatch",
            text.lowercased().hasPrefix("\(scheme.lowercased()):")
        {
            text = "hatch:" + text.dropFirst(scheme.count + 1)
        }
        guard HatchLinks.isLink(text) else { return false }
        guard let link = HatchLinks.parse(text, allowLoopbackHTTP: HatchHost.loopbackHTTP) else {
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
        if let standalone = host.standalone, !standalone.takes(open, instance: instance) { return }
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
    static func name(_ origin: String) -> String {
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
        guard let session = instances.session(for: origin), let account = host.pushAccount(origin, token: session.token)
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

    // MARK: - What the host tells the screen

    func startSoon(_ role: HostContract.Role) {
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

    func signInEnded(_ attemptId: String, outcome: String) {
        engine?.host.signInEnded(attemptId, outcome: outcome)
    }

    /// The instance's session is ending (`token`, while it still works), has
    /// ended or was replaced.
    func sessionEnding(_ origin: String, token: String? = nil) {
        downloads.stopAll(from: origin)
        NativeDevice.dropShared(origin)
        if let token { closingSessions.insert(token) }
        pushRevisions[origin, default: 0] += 1
        forgetSession(origin)
    }

    func forgetSession(_ origin: String) {
        pushStates[origin] = nil
        opens.drop(for: origin)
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
        downloads.fetch(url, from: origin, token: token) { [host] in host.refused(origin, token: token) }
    }

    /// Asks the instance about its session, in the engine that shows
    /// `origin`. False: no engine shows it.
    func askedAboutSession(_ origin: String, token: String) -> Bool {
        guard let engine, engine.role == .signedIn(origin: origin) else { return false }
        engine.host.refused(token: token)
        return true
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

    func copy(_ text: String) { UIPasteboard.general.string = text }

    func appsSignedOut(_ origin: String) async { await host.appsSignedOut(origin) }

    func consents(_ account: DeviceAccount) throws -> [NativeConsentEntry] { try host.standing.consents(account) }

    func withdraw(_ account: DeviceAccount, appId: String, capability: String) async -> Bool {
        await host.standing.withdraw(account, appId: appId, capability: capability)
    }

    func stopServer(_ account: DeviceAccount, session: String) { host.servers.stop(account, session: session) }

    /// Other devices can reach other Apps of `account` now.
    func serversChanged(_ account: DeviceAccount) {
        guard let engine, case .signedIn(account.origin) = engine.role else { return }
        engine.host.serversChanged(host.servers.sessions(account))
    }

    var language: String? { HostText.language }

    func languageChanged(_ language: String?) {
        HostText.language = language
    }

    func groundRead(_ ground: ThemeGround) { self.ground = ground }

    private var topmost: UIViewController {
        var top: UIViewController = self
        while let presented = top.presentedViewController { top = presented }
        return top
    }
}
