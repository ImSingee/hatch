import AppIntents
import HatchAppCore
import HatchGlance
import HatchGlanceUI
import HatchShellCore
import OSLog
import UIKit
import UserNotifications

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        // Requests to an instance carry its session: never keep responses.
        URLCache.shared.removeAllCachedResponses()
        URLCache.shared = URLCache(memoryCapacity: 0, diskCapacity: 0, diskPath: nil)
        // Before the launch ends, so the tap that launched the app arrives.
        UNUserNotificationCenter.current().delegate = PushController.shared
        // iOS launches the app without a scene to run a glance button's
        // intent, and after a push started a Live Activity (whose update
        // token the host reads).
        GlanceActionCenter.handler = { appId, actionId, source, instance in
            guard let host = await HatchHost.ready() else { return }
            await host.run(
                GlanceActionRequest(appId: appId, actionId: actionId, source: source.tap, instance: instance))
        }
        BackgroundRefresh.register()
        if HatchHost.ready() == nil {
            // Before the first unlock: once the device is unlocked.
            unlocked = NotificationCenter.default.addObserver(
                forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main
            ) { _ in MainActor.assumeIsolated { _ = HatchHost.ready() } }
        }
        return true
    }

    private var unlocked: NSObjectProtocol?

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushTokens.shared.received(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        PushTokens.shared.failed(error)
    }

    func application(
        _ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "Default", sessionRole: connectingSceneSession.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

extension GlanceTapSource {
    var tap: GlanceActionSource {
        switch self {
        case .widget(let id): return .widget(id)
        case .activity(let id): return .activity(id)
        }
    }
}

/// The glance buttons' intent, which iOS runs in this app's process.
@available(iOS 17.0, *)
struct HatchAppIntents: AppIntentsPackage {
    static var includedPackages: [any AppIntentsPackage.Type] { [HatchGlanceAppIntents.self] }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    private static let log = Logger(subsystem: "app.hatch.mobile", category: "expo")
    var window: UIWindow?
    private var shell: ShellController?
    /// The first foreground follows the launch, which checks nothing yet.
    private var launched = false

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        let shell = ShellController(host: .shared)
        window.rootViewController = shell
        window.makeKeyAndVisible()
        self.window = window
        self.shell = shell
        PushController.shared.opener = shell
        if let standalone = HatchHost.shared.standalone {
            standalone.offerQuickActions()
            if let item = options.shortcutItem { standalone.perform(item) }
        } else {
            retireExpoSessions()
        }
        // The link that launched the app.
        for context in options.urlContexts { shell.openURL(context.url) }
    }

    func windowScene(
        _ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        completionHandler(HatchHost.shared.standalone?.perform(shortcutItem) ?? false)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for context in URLContexts { shell?.openURL(context.url) }
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        PushController.shared.clearRecalledPlaceholders()
    }

    /// Release builds replace the Expo app under its identifier: its
    /// sessions are signed out on their instances and its Keychain items
    /// deleted. An instance that does not answer is tried again at later
    /// launches, five in all; then what is left is deleted unrevoked. Its
    /// push keys, in the group this app's extension reads, are deleted
    /// next, and that is tried again at every launch until it worked, so
    /// none decrypts a push without a session here. Its items open only
    /// while the device is unlocked, so a launch without protected data
    /// tries nothing.
    private func retireExpoSessions() {
        #if !DEBUG
            let done = "expoSessionsRetired", attempts = "expoSessionsAttempts", keysDone = "expoPushKeysRetired"
            let defaults = UserDefaults.standard
            guard UIApplication.shared.isProtectedDataAvailable else { return }
            // Its list of instances goes with them, so only once it is kept.
            guard defaults.bool(forKey: ShellController.expoInstancesDone) else { return }
            func removeKeys() {
                if PushDevice().removeForeignSharedKeys() {
                    defaults.set(true, forKey: keysDone)
                } else {
                    Self.log.error("cannot delete the Expo app's push keys yet")
                }
            }
            guard !defaults.bool(forKey: done) else {
                if !defaults.bool(forKey: keysDone) { removeKeys() }
                return
            }
            let attempt = defaults.integer(forKey: attempts) + 1
            defaults.set(attempt, forKey: attempts)
            Task { @MainActor in
                let client = InstanceClient(transport: URLSessionTransport())
                do {
                    if try await ExpoSessions.retire(keychain: SecurityKeychain(), client: client, last: attempt >= 5) {
                        defaults.set(true, forKey: done)
                        removeKeys()
                    }
                } catch {
                    Self.log.error("cannot read the Expo app's sessions: \(String(describing: error), privacy: .public)")
                }
            }
        #endif
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        shell?.enteredBackground()
        // Again, as the user may have picked another language.
        HatchHost.shared.standalone?.offerQuickActions()
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        guard launched else {
            launched = true
            return
        }
        shell?.enteredForeground()
    }
}
