import HatchAppCore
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
        return true
    }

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

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    private static let log = Logger(subsystem: "app.hatch.mobile", category: "expo")
    var window: UIWindow?
    private var shell: ShellController?
    /// The first foreground follows the launch, which checks nothing yet.
    private var launched = false

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        let shell = ShellController()
        window.rootViewController = shell
        window.makeKeyAndVisible()
        self.window = window
        self.shell = shell
        PushController.shared.opener = shell
        retireExpoSessions()
        // The link that launched the app.
        for context in options.urlContexts { shell.openURL(context.url) }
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
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        guard launched else {
            launched = true
            return
        }
        shell?.enteredForeground()
    }
}
