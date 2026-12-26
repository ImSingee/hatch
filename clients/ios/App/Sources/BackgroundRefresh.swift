import BackgroundTasks
import HatchShellCore
import OSLog
import UIKit

/// The one background refresh iOS gives the app: up to 30 seconds, at a
/// time iOS picks, for the Apps' background tasks (`BackgroundTaskCenter`)
/// and to ask whether Apps with alarms still may have them.
@MainActor
final class BackgroundRefresh: BackgroundTaskSystem {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "background-tasks")
    /// Named in Info.plist (`BGTaskSchedulerPermittedIdentifiers`).
    private static let identifier = "\(Bundle.main.bundleIdentifier ?? "").background-tasks"
    /// iOS gives 30 seconds and ends an app that takes more.
    private static let window: TimeInterval = 27

    /// When the refresh is needed, given when the tasks need it.
    var wanted: (_ tasks: Date?) -> Date? = { $0 }

    /// Must run before the app's launch ends: iOS launches the app for the
    /// refresh, with no scene.
    static func register() {
        let known = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
            MainActor.assumeIsolated { run(task) }
        }
        if !known { log.error("iOS does not know the background refresh \(identifier, privacy: .public)") }
    }

    private static func run(_ task: BGTask) {
        let end = Date().addingTimeInterval(window)
        // Before the first unlock no session can be read: asked for again
        // when the app next runs, or here once the device is unlocked.
        guard let host = HatchHost.ready() else {
            submit(at: Date().addingTimeInterval(15 * 60))
            return task.setTaskCompleted(success: false)
        }
        var check: Task<Void, Never>?
        var completed = false
        func complete(_ success: Bool) {
            guard !completed else { return }
            completed = true
            task.setTaskCompleted(success: success)
        }
        task.expirationHandler = {
            // iOS does not say on which queue; the run is written down
            // before the work is called complete.
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    host.tasks.expire()
                    check?.cancel()
                    complete(false)
                }
            }
        }
        let checking = Task { await host.checkStandingIfDue() }
        check = checking
        Task {
            await host.tasks.runDue(until: end)
            await checking.value
            complete(true)
        }
    }

    // MARK: - BackgroundTaskSystem

    func wake(at date: Date?) {
        guard let date = wanted(date) else {
            return BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.identifier)
        }
        Self.submit(at: date)
    }

    /// It takes the place of the request before it.
    private static func submit(at date: Date) {
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        request.earliestBeginDate = date
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch BGTaskScheduler.Error.unavailable {
            // The user turned background refresh off, or this is a Simulator.
            log.info("no background refresh here")
        } catch {
            log.error("no background refresh: \(String(describing: error), privacy: .public)")
        }
    }

    var obstacle: BackgroundTaskObstacle? {
        switch UIApplication.shared.backgroundRefreshStatus {
        case .denied: return .refreshOff
        case .restricted: return .restricted
        default: return ProcessInfo.processInfo.isLowPowerModeEnabled ? .lowPower : nil
        }
    }

    #if DEBUG && targetEnvironment(simulator)
        /// iOS never starts a refresh on a Simulator. Launched with
        /// `HATCH_RUN_BACKGROUND_TASKS=1`, a development build runs what is
        /// due whenever it goes to the background.
        func runOnSimulator(_ run: @escaping @MainActor (Date) async -> Void) {
            guard ProcessInfo.processInfo.environment["HATCH_RUN_BACKGROUND_TASKS"] == "1" else { return }
            let app = UIApplication.shared
            var held = UIBackgroundTaskIdentifier.invalid
            held = app.beginBackgroundTask { app.endBackgroundTask(held) }
            Task {
                Self.log.notice("running what is due, in the background: \(app.applicationState == .background)")
                await run(Date().addingTimeInterval(Self.window))
                Self.log.notice("ran what was due")
                app.endBackgroundTask(held)
            }
        }
    #endif
}
