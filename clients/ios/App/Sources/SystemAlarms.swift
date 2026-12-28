import AlarmKit
import AppIntents
import HatchAppCore
import HatchShellCore
import OSLog
import SwiftUI
import UIKit

/// The Apps' alarms in AlarmKit, which rings them by itself: with the app
/// closed, the device silent or in a Focus (`docs/alarms.md`, "iOS").
@available(iOS 26.0, *)
@MainActor
final class SystemAlarms: AlarmSystem {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "alarms")
    private let manager = AlarmManager.shared

    /// Runs `changed` whenever the user's permission, what the system has
    /// (one was stopped, say) or the device's zone changed.
    func watch(_ changed: @escaping @MainActor () async -> Void) {
        Task { [manager] in for await _ in manager.alarmUpdates { await changed() } }
        Task { [manager] in for await _ in manager.authorizationUpdates { await changed() } }
        Task {
            let zones = NotificationCenter.default.notifications(named: .NSSystemTimeZoneDidChange).map { _ in }
            for await _ in zones { await changed() }
        }
    }

    // MARK: - AlarmSystem

    func held() throws -> [UUID: AlarmPhase] {
        Dictionary(
            try manager.alarms.map { ($0.id, $0.state == .alerting ? .ringing : .waiting) }, uniquingKeysWith: { $1 })
    }

    func set(_ id: UUID, _ alarm: KeptAlarm, of account: DeviceAccount) async -> AlarmOutcome {
        guard let schedule = Self.schedule(alarm.record.alarm) else { return .failed }
        let open = AlarmButton(
            text: Self.text(HostText.open.text()), textColor: .white, systemImageName: "arrow.up.forward.app")
        let title = Self.text(alarm.title)
        let alert: AlarmPresentation.Alert
        if #available(iOS 26.1, *) {
            alert = .init(title: title, secondaryButton: open, secondaryButtonBehavior: .custom)
        } else {
            alert = .init(
                title: title,
                stopButton: AlarmButton(
                    text: Self.text(HostText.alarmStop.text()), textColor: .white, systemImageName: "stop.fill"),
                secondaryButton: open, secondaryButtonBehavior: .custom)
        }
        do {
            _ = try await manager.schedule(
                id: id,
                configuration: .alarm(
                    schedule: schedule,
                    attributes: AlarmAttributes<Nothing>(presentation: .init(alert: alert), tintColor: .orange),
                    // One that rings once is over with that.
                    stopIntent: alarm.record.alarm.weekdays == nil ? nil : StopAlarm(alarm: id),
                    secondaryIntent: OpenAlarmApp(
                        alarm: id, app: ShortcutAppID(origin: account.origin, appId: alarm.appId), slug: alarm.slug)))
            return .set
        } catch AlarmManager.AlarmError.maximumLimitReached {
            return .full
        } catch {
            Self.log.error("the system did not take an alarm: \(String(describing: error), privacy: .public)")
            return manager.authorizationState == .denied ? .denied : .failed
        }
    }

    func cancel(_ id: UUID) {
        silence(id)
        // One that rang for the last time is gone once it is stopped.
        if let held = try? held(), held[id] == nil { return }
        do {
            try manager.cancel(id: id)
        } catch {
            // Still there, it is found at the next `settle`.
            Self.log.error("the system did not forget an alarm: \(String(describing: error), privacy: .public)")
        }
    }

    func silence(_ id: UUID) {
        guard (try? held()[id]) == .ringing else { return }
        do {
            try manager.stop(id: id)
        } catch {
            Self.log.error("the system did not stop an alarm: \(String(describing: error), privacy: .public)")
        }
    }

    func ready(asking: Bool) async -> AlarmReadiness {
        var state = manager.authorizationState
        // Asked while the app is not in front, the system says no at once.
        if state == .notDetermined, asking, UIApplication.shared.applicationState == .active {
            do {
                state = try await manager.requestAuthorization()
            } catch {
                Self.log.error("the system did not ask for alarms: \(String(describing: error), privacy: .public)")
            }
        }
        switch state {
        case .authorized: return AlarmReadiness(.ready)
        case .notDetermined: return AlarmReadiness(.unasked)
        default: return .alarmsOff
        }
    }

    // MARK: - What the system is given

    /// A moment stays that moment; a time of day is the system's to follow
    /// into another zone.
    static func schedule(_ alarm: HatchAppCore.Alarm) -> AlarmKit.Alarm.Schedule? {
        if let at = alarm.at { return .fixed(Date(timeIntervalSince1970: Double(at) / 1000)) }
        guard let (hour, minute) = alarm.hourAndMinute else { return nil }
        let days: [Locale.Weekday] = [.monday, .tuesday, .wednesday, .thursday, .friday, .saturday, .sunday]
        return .relative(
            .init(
                time: .init(hour: hour, minute: minute),
                repeats: alarm.weekdays.map { .weekly($0.map { days[$0 - 1] }) } ?? .never))
    }

    /// `text` as it is: never looked up as one of the app's own words, nor
    /// read as a format.
    static func text(_ text: String) -> LocalizedStringResource {
        LocalizedStringResource("alarm.text", defaultValue: "\(text)")
    }

    struct Nothing: AlarmMetadata {}
}

/// "Stop" on a repeating alarm that rings. The App may have set it anew
/// meanwhile: the one that rang then goes, or the system rings it again at its
/// old time. iOS runs it in this app, which it starts in the background.
@available(iOS 26.0, *)
struct StopAlarm: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stop"
    static let isDiscoverable = false
    static var supportedModes: IntentModes { .background }

    @Parameter(title: "Alarm") var alarm: String

    init() {}

    init(alarm: UUID) { self.alarm = alarm.uuidString }

    @MainActor
    func perform() async throws -> some IntentResult {
        if let id = UUID(uuidString: alarm) { try? AlarmManager.shared.stop(id: id) }
        await HatchHost.ready()?.alarms?.settle()
        return .result()
    }
}

/// "Open" on an alarm that rings: ends it and shows its App. iOS runs it in
/// this app, brought to the front first.
@available(iOS 26.0, *)
struct OpenAlarmApp: LiveActivityIntent {
    static let title: LocalizedStringResource = "Open"
    static let isDiscoverable = false
    static var supportedModes: IntentModes { .foreground(.immediate) }

    @Parameter(title: "Alarm") var alarm: String
    @Parameter(title: "Instance") var instance: String
    @Parameter(title: "App") var app: String
    @Parameter(title: "Address") var slug: String

    init() {}

    init(alarm: UUID, app: ShortcutAppID, slug: String) {
        self.alarm = alarm.uuidString
        self.instance = app.origin
        self.app = app.appId
        self.slug = slug
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        if let id = UUID(uuidString: alarm) { try? AlarmManager.shared.stop(id: id) }
        await HatchHost.ready()?.openAlarmApp(ShortcutAppID(origin: instance, appId: app), at: slug)
        return .result()
    }
}
