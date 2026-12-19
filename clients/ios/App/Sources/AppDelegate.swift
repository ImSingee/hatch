import HatchAppCore
import HatchShellCore
import OSLog
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        // Requests to an instance carry its session: never keep responses.
        URLCache.shared.removeAllCachedResponses()
        URLCache.shared = URLCache(memoryCapacity: 0, diskCapacity: 0, diskPath: nil)
        return true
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
        retireExpoSessions()
    }

    /// Release builds replace the Expo app under its identifier: its
    /// sessions are signed out on their instances and its Keychain items
    /// deleted. An instance that does not answer is tried again at later
    /// launches, five in all; then what is left is deleted unrevoked. Its
    /// items open only while the device is unlocked, so a launch without
    /// protected data tries nothing.
    private func retireExpoSessions() {
        #if !DEBUG
            let done = "expoSessionsRetired", attempts = "expoSessionsAttempts"
            let defaults = UserDefaults.standard
            guard !defaults.bool(forKey: done), UIApplication.shared.isProtectedDataAvailable else { return }
            let attempt = defaults.integer(forKey: attempts) + 1
            defaults.set(attempt, forKey: attempts)
            Task { @MainActor in
                let client = InstanceClient(transport: URLSessionTransport())
                do {
                    if try await ExpoSessions.retire(keychain: SecurityKeychain(), client: client, last: attempt >= 5) {
                        defaults.set(true, forKey: done)
                    }
                } catch {
                    Self.log.error("cannot read the Expo app's sessions: \(String(describing: error), privacy: .public)")
                }
            }
        #endif
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        guard launched else {
            launched = true
            return
        }
        shell?.enteredForeground()
    }
}
