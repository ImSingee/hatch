import HatchAppCore
import HatchShellCore
import NativeShell
import OSLog
import SafariServices
import UIKit

/// The app's one screen: the engine that runs the platform UI, for the
/// instance picker or for one signed-in instance. Switching stops the engine
/// and starts the right one ("One instance per engine").
@MainActor
final class ShellController: UIViewController, InstanceHostDelegate, ShellServices {
    private static let log = Logger(subsystem: "app.hatch.mobile", category: "shell")

    private let client: InstanceClient
    private let instances: InstanceHost
    private var engine: PlatformEngine?
    /// The role asked for last: a start waits until the call that asked has
    /// its answer, and only the newest one runs.
    private var pending: HostContract.Role?
    private let failure = UILabel()

    init() {
        client = InstanceClient(transport: URLSessionTransport())
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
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
        if engine == nil && failure.isHidden { start(instances.launchRole) }
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { NshAppView.preferredStatusBarStyle }
    override var prefersStatusBarHidden: Bool { NshAppView.prefersStatusBarHidden }

    // MARK: - Engines

    private func start(_ role: HostContract.Role) {
        engine?.stop()
        engine = nil
        let next = PlatformEngine(role: role, instances: instances, client: client, services: self)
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
            try next.load()
            failure.isHidden = true
        } catch {
            Self.log.error("cannot start the platform UI: \(String(describing: error), privacy: .public)")
            next.stop()
            engine = nil
            // An instance's engine that cannot start leaves the way to the
            // others open; only a picker that cannot start is the end.
            if case .signedIn = role { return start(.picker) }
            failure.text = "Hatch could not start. Reinstall the app."
            failure.isHidden = false
        }
        setNeedsStatusBarAppearanceUpdate()
    }

    /// The app is back in front: the session may have ended meanwhile, and
    /// the theme may have changed.
    func enteredForeground() {
        guard let host = engine?.host else { return }
        host.refreshTheme()
        Task { await host.checkSession() }
    }

    // MARK: - InstanceHostDelegate

    func instanceHost(start role: HostContract.Role) {
        // After the call that asked has answered.
        pending = role
        DispatchQueue.main.async { [weak self] in
            guard let self, let role = self.pending else { return }
            self.pending = nil
            self.start(role)
        }
    }

    func instanceHost(signInEnded attemptId: String, outcome: String) {
        engine?.host.signInEnded(attemptId, outcome: outcome)
    }

    func instanceHost(willSignOut origin: String, token: String) async {
        // This device registers for push in a later step; nothing to drop yet.
    }

    func instanceHost(removed origin: String) {
        try? FileManager.default.removeItem(at: BuiltInPlatformUI.storage(of: origin))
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

    func showLicenses() -> Bool {
        guard let notices = NoticesController.load() else { return false }
        let navigation = UINavigationController(rootViewController: notices)
        topmost.present(navigation, animated: true)
        return true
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
