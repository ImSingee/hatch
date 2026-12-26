import Foundation

/// When the app's background refresh asks the instances whether the Apps
/// with alarms still may have them (`NativeStanding`): nothing else tells
/// this device that one ended. It shares the refresh with the Apps'
/// background tasks.
public enum StandingSchedule {
    /// iOS runs a refresh when it likes, a few times a day at best.
    public static let every: TimeInterval = 4 * 60 * 60

    /// `keeps`: whether any App has alarms; nil when that is not known now.
    public static func isDue(keeps: Bool?, checked: Date?, now: Date) -> Bool {
        next(keeps: keeps, checked: checked, now: now).map { $0 <= now } ?? false
    }

    /// When the app needs the refresh next: for `tasks`, or for this.
    public static func wake(tasks: Date?, keeps: Bool?, checked: Date?, now: Date) -> Date? {
        [tasks, next(keeps: keeps, checked: checked, now: now)].compactMap { $0 }.min()
    }

    private static func next(keeps: Bool?, checked: Date?, now: Date) -> Date? {
        guard keeps != false else { return nil }
        // A clock set back since does not put it off.
        guard let checked, checked <= now else { return now }
        return checked.addingTimeInterval(every)
    }
}
