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

    /// Runs `changed` whenever the user's permission or what the system has
    /// changed: one was stopped, say.
    func watch(_ changed: @escaping @MainActor () async -> Void) {
        Task { [manager] in for await _ in manager.alarmUpdates { await changed() } }
        Task { [manager] in for await _ in manager.authorizationUpdates { await changed() } }
    }

    // MARK: - AlarmSystem

    func held() throws -> [UUID: AlarmPhase] {
        Dictionary(
            try manager.alarms.map { alarm in
                guard alarm.state == .alerting else { return (alarm.id, .waiting) }
                let since = Self.due(alarm.schedule, by: Date(), in: .autoupdatingCurrent)
                return (alarm.id, .ringing(since: Int(since.timeIntervalSince1970 * 1000)))
            }, uniquingKeysWith: { $1 })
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
                    secondaryIntent: OpenAlarmApp(alarm: id, instance: account.origin, slug: alarm.slug)))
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
        guard (try? held())?[id]?.isRinging == true else { return }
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

    /// When one that rings at `now` came due: the system does not say.
    static func due(_ schedule: AlarmKit.Alarm.Schedule?, by now: Date, in calendar: Calendar) -> Date {
        switch schedule {
        case .fixed(let date): return date
        case .relative(let relative):
            let time = DateComponents(hour: relative.time.hour, minute: relative.time.minute, second: 0)
            // The day does not matter: it rings, so its day came.
            return calendar.nextDate(after: now, matching: time, matchingPolicy: .nextTime, direction: .backward) ?? now
        default: return now
        }
    }

    /// `text` as it is: never looked up as one of the app's own words, nor
    /// read as a format.
    static func text(_ text: String) -> LocalizedStringResource {
        LocalizedStringResource("alarm.text", defaultValue: "\(text)")
    }

    struct Nothing: AlarmMetadata {}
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
    @Parameter(title: "App") var slug: String

    init() {}

    init(alarm: UUID, instance: String, slug: String) {
        self.alarm = alarm.uuidString
        self.instance = instance
        self.slug = slug
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        if let id = UUID(uuidString: alarm) { try? AlarmManager.shared.stop(id: id) }
        HatchHost.ready()?.openApp(slug, on: instance)
        return .result()
    }
}
