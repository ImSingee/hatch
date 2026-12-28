import Foundation

/// An alarm as an App sets it (`hatch.native.alarm.set`, `docs/alarms.md`):
/// once at a moment (`at`), or at a `time` of day, once or on `weekdays`.
public struct Alarm: Codable, Equatable, Sendable {
    public static let capability = "alarm"
    static let maxTitleLength = 80
    /// Up to the largest whole number JavaScript holds exactly.
    static let moments = 0...9_007_199_254_740_991

    /// The App's own name for it.
    public let id: String
    public let title: String
    /// Unix milliseconds.
    public let at: Int?
    /// `HH:MM`, in the zone the device is in then.
    public let time: String?
    /// 1 (Monday) to 7 (Sunday), sorted; nil: once.
    public let weekdays: [Int]?

    /// The hour and minute of `time`.
    public var hourAndMinute: (hour: Int, minute: Int)? {
        guard let parts = time?.split(separator: ":"), parts.count == 2, let hour = Int(parts[0]),
            let minute = Int(parts[1])
        else { return nil }
        return (hour, minute)
    }

    public var json: [String: Any] {
        var out: [String: Any] = ["id": id, "title": title]
        if let at { out["at"] = at }
        if let time { out["time"] = time }
        if let weekdays { out["weekdays"] = weekdays }
        return out
    }

    /// An id of an alarm, or nil.
    public static func id(_ value: Any?) -> String? {
        (value as? String).flatMap { BackgroundTaskDeclaration.isName($0) ? $0 : nil }
    }

    /// What the App asked for; throws `invalid_argument`.
    public static func read(_ args: [String: Any]) throws -> Alarm {
        func wrong(_ message: String) -> PlatformError { PlatformError(code: "invalid_argument", message: message) }
        func given(_ name: String) -> Any? { args[name].flatMap { $0 is NSNull ? nil : $0 } }
        func whole(_ value: Any) -> Int? {
            guard !JSON.isBool(value), let number = value as? NSNumber else { return nil }
            return Int(exactly: number.doubleValue)
        }
        guard let id = id(given("id")) else { throw wrong("An alarm's id is 1 to 64 letters, digits, - or _.") }
        guard let title = (given("title") as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) else {
            throw wrong("An alarm needs a title.")
        }
        guard (1...maxTitleLength).contains(title.utf16.count), !title.unicodeScalars.contains(where: unprintable) else {
            throw wrong("An alarm's title is one line of 1 to \(maxTitleLength) characters.")
        }
        var at: Int?
        if let value = given("at") {
            guard let moment = whole(value), moments.contains(moment) else {
                throw wrong("An alarm's at is a time in Unix milliseconds.")
            }
            at = moment
        }
        var time: String?
        if let value = given("time") {
            guard let text = value as? String, isTime(text) else {
                throw wrong("An alarm's time is HH:MM, from 00:00 to 23:59.")
            }
            time = text
        }
        var weekdays: [Int] = []
        if let value = given("weekdays") {
            guard let list = value as? [Any] else { throw wrong("An alarm's weekdays are a list.") }
            weekdays = try Set(
                list.map {
                    guard let day = whole($0), (1...7).contains(day) else {
                        throw wrong("An alarm's weekdays are 1 (Monday) to 7 (Sunday).")
                    }
                    return day
                }
            ).sorted()
        }
        guard (at == nil) != (time == nil) else { throw wrong("An alarm needs either at or time.") }
        guard at == nil || weekdays.isEmpty else { throw wrong("Only an alarm with a time repeats on weekdays.") }
        return Alarm(id: id, title: title, at: at, time: time, weekdays: weekdays.isEmpty ? nil : weekdays)
    }

    /// Line breaks and other controls, and marks that turn the direction of
    /// the text around them.
    private static func unprintable(_ scalar: Unicode.Scalar) -> Bool {
        scalar.properties.generalCategory == .control
            || [0x2028...0x2029, 0x202A...0x202E, 0x2066...0x2069].contains { $0.contains(scalar.value) }
    }

    private static func isTime(_ text: String) -> Bool {
        let bytes = Array(text.utf8)
        guard bytes.count == 5, bytes[2] == 0x3A, [0, 1, 3, 4].allSatisfy({ (0x30...0x39).contains(bytes[$0]) }) else {
            return false
        }
        return (bytes[0] - 0x30) * 10 + (bytes[1] - 0x30) < 24 && bytes[3] < 0x36
    }
}

/// A set alarm: what the App asked for and when it rings next.
public struct AlarmRecord: Codable, Equatable, Sendable {
    /// How late an alarm still counts as ringing, not as missed.
    static let late = 10 * 60_000

    public let alarm: Alarm
    /// Unix milliseconds.
    public let next: Int
    /// The date (`YYYY-MM-DD`) a time of day without weekdays is for: that
    /// date in whatever zone the device is in then.
    public let day: String?

    init(alarm: Alarm, next: Int, day: String? = nil) {
        self.alarm = alarm
        self.next = next
        self.day = day
    }

    /// Whether it is one that `first` or `settle` could have made: of a
    /// record read from a file, any other is damaged.
    public var isSound: Bool {
        let isDay = day.map { $0.utf8.count == 10 && $0.split(separator: "-").compactMap { Int($0) }.count == 3 } ?? true
        return isDay && Alarm.moments.contains(next) && (try? Alarm.read(alarm.json)) == alarm
    }

    /// The alarm as an App reads it.
    public var json: [String: Any] { alarm.json.merging(["next": next]) { _, next in next } }

    /// What becomes of an alarm looked at now.
    public struct Settled: Equatable, Sendable {
        /// Nil: it is over.
        public let keeps: AlarmRecord?
        /// It is due.
        public let rings: Bool
        /// When it should have rung, if that is long ago: the first such time
        /// of a repeating one, whose latest may still ring.
        public let missed: Int?
    }

    /// When `alarm` rings first after `now`; nil for a moment that is past.
    public static func first(_ alarm: Alarm, now: Int, zone: TimeZone) -> AlarmRecord? {
        if let at = alarm.at { return at > now ? AlarmRecord(alarm: alarm, next: at) : nil }
        // A day more than a week: today's may be past, and next week's is
        // the same weekday.
        for offset in 0...8 {
            if let record = due(alarm, offset, from: now, zone), record.next > now { return record }
        }
        return nil
    }

    /// When a repeating `alarm` was due last, up to `now`.
    private static func last(_ alarm: Alarm, now: Int, zone: TimeZone) -> Int? {
        for offset in 0...8 {
            if let record = due(alarm, -offset, from: now, zone), record.next <= now { return record.next }
        }
        return nil
    }

    /// `alarm` on the day `offset` days from the one `now` is in; nil when it
    /// does not ring that day.
    private static func due(_ alarm: Alarm, _ offset: Int, from now: Int, _ zone: TimeZone) -> AlarmRecord? {
        let today = calendar(zone).dateComponents([.year, .month, .day], from: date(now))
        guard let start = days.date(from: today), let day = days.date(byAdding: .day, value: offset, to: start)
        else { return nil }
        // Calendar's 1 is Sunday.
        let weekday = (days.component(.weekday, from: day) + 5) % 7 + 1
        if let weekdays = alarm.weekdays, !weekdays.contains(weekday) { return nil }
        let parts = days.dateComponents([.year, .month, .day], from: day)
        guard let next = moment(parts, alarm, zone) else { return nil }
        let name = String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
        return AlarmRecord(alarm: alarm, next: next, day: alarm.weekdays == nil ? name : nil)
    }

    /// What becomes of it at `now` with the device in `zone`. `waiting`: it
    /// did not ring yet, as the system that follows the zone by itself says.
    public func settle(now: Int, zone: TimeZone, waiting: Bool = false) -> Settled {
        // One that came due is judged by when it was set for, not by a zone
        // the device is in only since: unless it did not, and its time is
        // still to come there.
        let there = dated(zone) ?? next
        let due = next > now || (waiting && there > now) ? there : next
        let following = alarm.weekdays == nil ? nil : Self.first(alarm, now: now, zone: zone)
        if due > now {
            return Settled(
                keeps: following ?? AlarmRecord(alarm: alarm, next: due, day: day), rings: false, missed: nil)
        }
        // A repeating one may have been due again since.
        let latest = alarm.weekdays == nil ? due : max(due, Self.last(alarm, now: now, zone: zone) ?? due)
        let rings = now - latest <= Self.late
        return Settled(keeps: following, rings: rings, missed: rings && due == latest ? nil : due)
    }

    /// The moment of `day`'s time in `zone`.
    private func dated(_ zone: TimeZone) -> Int? {
        guard let numbers = day?.split(separator: "-").compactMap({ Int($0) }), numbers.count == 3 else { return nil }
        return Self.moment(DateComponents(year: numbers[0], month: numbers[1], day: numbers[2]), alarm, zone)
    }

    /// A time the clocks skip that day is as much later; of one they repeat,
    /// the first.
    private static func moment(_ day: DateComponents, _ alarm: Alarm, _ zone: TimeZone) -> Int? {
        guard let time = alarm.hourAndMinute else { return nil }
        var parts = day
        parts.hour = time.hour
        parts.minute = time.minute
        return calendar(zone).date(from: parts).map { Int(($0.timeIntervalSince1970 * 1000).rounded()) }
    }

    private static func date(_ milliseconds: Int) -> Date { Date(timeIntervalSince1970: Double(milliseconds) / 1000) }

    private static func calendar(_ zone: TimeZone) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar
    }

    /// Counts days alone, in a zone whose days all have 24 hours.
    private static let days = calendar(TimeZone(secondsFromGMT: 0)!)
}
