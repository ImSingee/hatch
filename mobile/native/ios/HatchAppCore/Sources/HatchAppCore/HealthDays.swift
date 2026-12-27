import Foundation

/// A day of `daily`: from midnight to midnight where the device is, or for
/// sleep from 18:00 the evening before to 18:00, so that a night counts whole
/// for the day it ends on.
public struct HealthDay: Equatable, Sendable {
    /// `YYYY-MM-DD`.
    public let name: String
    public let start: Date
    /// Where the next day starts.
    public let end: Date

    private static let evening = 18

    init(_ number: Int, of type: HealthType, in zone: TimeZone) {
        let calendar = Self.calendar(zone)
        name = Self.name(number)
        if type.kind == .sleep {
            start = Self.moment(number - 1, Self.evening, calendar)
            end = Self.moment(number, Self.evening, calendar)
        } else {
            start = calendar.startOfDay(for: Self.moment(number, 12, calendar))
            end = calendar.startOfDay(for: Self.moment(number + 1, 12, calendar))
        }
    }

    /// The day as an App reads it.
    public func json(_ total: HealthTotal) -> [String: Any] { total.json.merging(["day": name]) { $1 } }

    /// The days that have something; one without is left out, as nobody can
    /// tell none from not known.
    public static func json(_ days: [HealthDay], _ totals: [HealthTotal?], of type: HealthType) -> [[String: Any]] {
        zip(days, totals).compactMap { day, total in
            // The system divides a walk over midnight, and with it a step.
            if type.unit == "count", case .sum(let sum)? = total { return day.json(.sum(sum.rounded())) }
            return total.map(day.json)
        }
    }

    /// The minutes of each day that `samples` cover, each minute once, however
    /// many records name it, and none in which a workout was paused.
    public static func covered(_ days: [HealthDay], by samples: [HealthSample]) -> [HealthTotal?] {
        days.map { day in
            let seconds = Self.covered(samples.flatMap(\.active).compactMap { day.clip($0.lowerBound, $0.upperBound) })
            return seconds > 0 ? .sum(seconds / 60) : nil
        }
    }

    static func covered(_ spans: [Range<Date>]) -> TimeInterval {
        var seconds: TimeInterval = 0
        var reached = Date.distantPast
        for span in spans.sorted(by: { $0.lowerBound < $1.lowerBound }) where span.upperBound > reached {
            seconds += span.upperBound.timeIntervalSince(max(reached, span.lowerBound))
            reached = span.upperBound
        }
        return seconds
    }

    /// The time of a workout without its pauses, which `events` begin (true)
    /// and end. It lasted `seconds`: where the events leave more, as in a
    /// record that says only how long it was, the end is cut.
    public static func active(
        _ start: Date, _ end: Date, pauses events: [(at: Date, begins: Bool)], lasting seconds: TimeInterval
    ) -> [Range<Date>] {
        var spans: [Range<Date>] = []
        var since: Date? = start
        for event in events.sorted(by: { $0.at < $1.at }) {
            let at = min(max(event.at, start), end)
            if event.begins, let from = since {
                spans.append(from..<at)
                since = nil
            } else if !event.begins, since == nil {
                since = at
            }
        }
        if let since, since < end { spans.append(since..<end) }
        var left = seconds
        return spans.compactMap { span in
            let end = min(span.upperBound, span.lowerBound.addingTimeInterval(max(left, 0)))
            left -= end.timeIntervalSince(span.lowerBound)
            return span.lowerBound < end ? span.lowerBound..<end : nil
        }
    }

    /// The part of a period in this day.
    func clip(_ start: Date, _ end: Date) -> Range<Date>? {
        let from = max(start, self.start)
        let to = min(end, self.end)
        return from < to ? from..<to : nil
    }

    // MARK: - Days as numbers, counted from 1970-01-01

    /// The day `date` is in.
    static func number(of date: Date, in zone: TimeZone) -> Int {
        let parts = calendar(zone).dateComponents([.year, .month, .day], from: date)
        return Int((utc.date(from: parts)!.timeIntervalSince1970 / 86_400).rounded(.down))
    }

    /// Nil for what is no date.
    static func number(named name: String) -> Int? {
        let parts = name.split(separator: "-", omittingEmptySubsequences: false).map { Int($0) }
        guard name.utf8.count == 10, parts.count == 3, let year = parts[0], let month = parts[1], let day = parts[2],
            (1900...2999).contains(year),
            let date = utc.date(from: DateComponents(year: year, month: month, day: day))
        else { return nil }
        let number = Int((date.timeIntervalSince1970 / 86_400).rounded(.down))
        return self.name(number) == name ? number : nil
    }

    private static func parts(_ number: Int) -> DateComponents {
        utc.dateComponents([.year, .month, .day], from: Date(timeIntervalSince1970: Double(number) * 86_400))
    }

    private static func name(_ number: Int) -> String {
        let parts = parts(number)
        return String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
    }

    private static func moment(_ number: Int, _ hour: Int, _ calendar: Calendar) -> Date {
        var parts = parts(number)
        parts.hour = hour
        return calendar.date(from: parts)!
    }

    private static func calendar(_ zone: TimeZone) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar
    }

    private static let utc = calendar(TimeZone(secondsFromGMT: 0)!)
}

/// The minutes of a night. Phone, watch and other apps each record it, in
/// periods that overlap: at any moment the record of the source that knows the
/// night best counts, and others only where it has none.
public struct SleepTotal: Equatable, Sendable {
    private var seconds: [SleepStage: TimeInterval] = [:]

    private init() {}

    /// The night of each of `days`, which follow one another.
    public static func nights(_ samples: [HealthSample], _ days: [HealthDay]) -> [HealthTotal?] {
        // A year has tens of thousands of records: each day only sees its own.
        let sorted = samples.sorted { $0.start < $1.start }
        var next = 0
        var open: [HealthSample] = []
        return days.map { day in
            open.removeAll { $0.end <= day.start }
            while next < sorted.count, sorted[next].start < day.end {
                open.append(sorted[next])
                next += 1
            }
            return of(open, in: day).map(HealthTotal.sleep)
        }
    }

    /// Nil when nothing was recorded that day.
    static func of(_ samples: [HealthSample], in day: HealthDay) -> SleepTotal? {
        struct Period {
            let stage: SleepStage
            let span: Range<Date>
        }
        var sources: [String: [Period]] = [:]
        for sample in samples {
            guard case .sleep(let stage) = sample.value, let span = day.clip(sample.start, sample.end) else { continue }
            sources[sample.source, default: []].append(Period(stage: stage, span: span))
        }
        guard !sources.isEmpty else { return nil }
        func time(_ periods: [Period], in stages: Set<SleepStage>) -> TimeInterval {
            HealthDay.covered(periods.filter { stages.contains($0.stage) }.map(\.span))
        }
        // Whoever tells the stages of most of it knows it best, then whoever
        // saw most of it.
        let ranked = sources.sorted { a, b in
            let known = (time(a.value, in: staged), time(b.value, in: staged))
            if known.0 != known.1 { return known.0 > known.1 }
            let slept = (time(a.value, in: sleeping), time(b.value, in: sleeping))
            if slept.0 != slept.1 { return slept.0 > slept.1 }
            return a.key < b.key
        }.map { $0.value.filter { $0.stage != .inBed } }

        var total = SleepTotal()
        let edges = Set(ranked.joined().flatMap { [$0.span.lowerBound, $0.span.upperBound] }).sorted()
        for (from, to) in zip(edges, edges.dropFirst()) {
            let stages = ranked.lazy.map { periods in Set(periods.filter { $0.span.contains(from) }.map(\.stage)) }
                .first { !$0.isEmpty }
            if let stage = stages.flatMap({ stages in precedence.first(where: stages.contains) }) {
                total.seconds[stage, default: 0] += to.timeIntervalSince(from)
            }
        }
        total.seconds[.inBed] = HealthDay.covered(sources.values.joined().map(\.span))
        return total
    }

    private static let staged: Set<SleepStage> = [.light, .deep, .rem]
    private static let sleeping: Set<SleepStage> = [.asleep, .light, .deep, .rem]
    /// Of what one source says of the same moment, the first: the most exact.
    private static let precedence: [SleepStage] = [.deep, .rem, .light, .awake, .asleep]

    var json: [String: Any] {
        func minutes(_ stages: [SleepStage]) -> Int {
            Int((stages.reduce(0) { $0 + (seconds[$1] ?? 0) } / 60).rounded())
        }
        return [
            "asleep": minutes([.asleep, .light, .deep, .rem]), "light": minutes([.light]), "deep": minutes([.deep]),
            "rem": minutes([.rem]), "awake": minutes([.awake]), "inBed": minutes([.inBed]),
        ]
    }
}
