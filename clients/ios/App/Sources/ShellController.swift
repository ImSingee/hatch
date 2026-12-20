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
final class ShellController: UIViewController, InstanceHostDelegate, ShellServices {
    private static let log = Logger(subsystem: "app.hatch.mobile", category: "shell")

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

    init() {
        client = InstanceClient(transport: transport)
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        directories = InstanceDirectories(support: support, caches: caches)
        #if DEBUG
            let loopbackHTTP = true
        #else
            let loopbackHTTP = false
        #endif
        instances = InstanceHost(
            storage: KeychainStorage(directory: support.appendingPathComponent("Instances", isDirectory: true)),
            client: client, allowLoopbackHTTP: loopbackHTTP)
        super.init(nibName: nil, bundle: nil)
        instances.delegate = self
        // Before anything opens an instance's files.
        directories.migrate(instances.origins)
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

    /// The instance's one trust store, shared by everything started for it.
    private func trust(for origin: String) -> InstanceTrust {
        if let trust = trusts[origin] { return trust }
        let trust = InstanceTrust(
            directory: directories.instance(origin), makeStore: { try NshStore(directory: $0) })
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
        // Each account keeps its own App storage.
        let account = SHA256.hash(data: Data(session.user.id.utf8)).map { String(format: "%02x", $0) }.joined()
        return AppLauncher(
            origin: origin, url: url, token: token, transport: transport, packages: appPackages(for: origin),
            accountDirectory: AppStorage.accountDirectory(directories.instance(origin), accountKey: account),
            cacheRoot: directories.apps(origin).appendingPathComponent("engine", isDirectory: true),
            unauthorized: { [weak self] in
                guard let self, self.instances.expire(origin: origin, token: token) else { return }
                self.instanceHost(start: .picker)
            })
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0xED / 255, green: 0xEB / 255, blue: 0xE6 / 255, alpha: 1)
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
        if starts == 0 { start(instances.launchRole) }
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { NshAppView.preferredStatusBarStyle }
    override var prefersStatusBarHidden: Bool { NshAppView.prefersStatusBarHidden }

    // MARK: - Engines

    /// Stops the engine and starts `role`'s: for a signed-in instance, the
    /// instance's package if one on this device passes every check, else the
    /// built-in copy. The network is not waited for.
    private func start(_ role: HostContract.Role) {
        starts += 1
        let start = starts
        stopEngine()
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
    }

    private func run(_ role: HostContract.Role, _ choice: PlatformUiChoice) {
        let next = PlatformEngine(
            role: role, instances: instances, client: client, services: self, directories: directories,
            launcher: launcher(for: role))
        next.view.translatesAutoresizingMaskIntoConstraints = false
        view.insertSubview(next.view, at: 0)
        NSLayoutConstraint.activate([
            next.view.topAnchor.constraint(equalTo: view.topAnchor),
            next.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            next.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            next.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        engine = next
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
            failure.text = "Hatch could not start. Reinstall the app."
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
    func enteredForeground() {
        schedule?.now()
        guard let host = engine?.host else { return }
        host.refreshTheme()
        Task { await host.checkSession() }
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
        engine?.host.signInEnded(attemptId, outcome: outcome)
    }

    func instanceHost(willSignOut origin: String, token: String) async {
        // This device registers for push in a later step; nothing to drop yet.
    }

    func instanceHost(removed origin: String) async {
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

    /// Tells the user, over the picker, why the instance did not open.
    private func couldNotOpen(_ origin: String, because error: Error) {
        // The instance as the picker and the sign-out name it: host and port.
        let name = origin.components(separatedBy: "://").last ?? origin
        let alert = UIAlertController(
            title: "Couldn't open \(name)",
            message: "\(error.localizedDescription)\n\nYou are still signed in. Choose it to try again, or update the app.",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        // After the picker's own start, on a later turn.
        DispatchQueue.main.async { [weak self] in self?.topmost.present(alert, animated: true) }
    }

    func showLicenses() -> Bool {
        guard let notices = NoticesController.load() else { return false }
        let navigation = UINavigationController(rootViewController: notices)
        topmost.present(navigation, animated: true)
        return true
    }

    func appsSignedOut(_ origin: String) {
        // Each account has its own storage, so another account never finds
        // it even if this fails.
        if !AppStorage.forget(directories.instance(origin)) {
            Self.log.error("could not delete what Apps saved for a signed-out account")
        }
    }

    func languageChanged(_ language: String?) {
        // The host has no screens of its own to translate yet.
    }

    private var topmost: UIViewController {
        var top: UIViewController = self
        while let presented = top.presentedViewController { top = presented }
        return top
    }
}
