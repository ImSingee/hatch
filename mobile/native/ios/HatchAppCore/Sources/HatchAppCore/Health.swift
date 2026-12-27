import Foundation

/// A kind of health data (`docs/health.md`): the platform's catalog
/// (`HEALTH_DATA_TYPES`), which the shared cases keep equal. Each has one
/// unit on every device.
public enum HealthType: String, CaseIterable, Sendable {
    case steps
    case distance
    case cyclingDistance = "cycling-distance"
    case floors
    case activeEnergy = "active-energy"
    case restingEnergy = "resting-energy"
    case exerciseMinutes = "exercise-minutes"
    case wheelchairPushes = "wheelchair-pushes"
    case workouts
    case heartRate = "heart-rate"
    case restingHeartRate = "resting-heart-rate"
    case walkingHeartRate = "walking-heart-rate"
    case heartRateVariability = "heart-rate-variability"
    case bloodOxygen = "blood-oxygen"
    case respiratoryRate = "respiratory-rate"
    case vo2Max = "vo2-max"
    case bloodPressure = "blood-pressure"
    case bloodGlucose = "blood-glucose"
    case bodyTemperature = "body-temperature"
    case sleep
    case mindfulness
    case weight
    case height
    case bodyFat = "body-fat"
    case leanBodyMass = "lean-body-mass"
    case water
    case energyEaten = "energy-eaten"
    case caffeine
    case menstruation

    /// What one record of it is, and what a day of it comes to.
    public enum Kind: String, Sendable {
        /// A number over a period; a day is their sum.
        case amount
        /// A number at a moment; a day is their sum.
        case intake
        /// A number at a moment; a day has a lowest, highest and average one.
        case reading
        /// A number at a moment; a day has an average.
        case level
        /// Two numbers at a moment; a day has the average of each.
        case pressure
        /// A period; a day is the minutes covered.
        case period
        /// A period with an activity; a day is the minutes covered.
        case workout
        /// A period with a stage; a day has the minutes of each.
        case sleep
        /// A period with a flow; nothing to sum up.
        case flow
    }

    public var kind: Kind {
        switch self {
        case .steps, .distance, .cyclingDistance, .floors, .activeEnergy, .restingEnergy, .exerciseMinutes,
            .wheelchairPushes:
            return .amount
        case .water, .energyEaten, .caffeine: return .intake
        case .heartRate, .bloodOxygen, .respiratoryRate, .bloodGlucose, .bodyTemperature: return .reading
        case .restingHeartRate, .walkingHeartRate, .heartRateVariability, .vo2Max, .weight, .height, .bodyFat,
            .leanBodyMass:
            return .level
        case .bloodPressure: return .pressure
        case .mindfulness: return .period
        case .workouts: return .workout
        case .sleep: return .sleep
        case .menstruation: return .flow
        }
    }

    /// Nil for one without a number.
    public var unit: String? {
        switch self {
        case .steps, .floors, .wheelchairPushes: return "count"
        case .distance, .cyclingDistance, .height: return "m"
        case .activeEnergy, .restingEnergy, .energyEaten: return "kcal"
        case .exerciseMinutes: return "min"
        case .heartRate, .restingHeartRate, .walkingHeartRate: return "bpm"
        case .heartRateVariability: return "ms"
        case .bloodOxygen, .bodyFat: return "%"
        case .respiratoryRate: return "/min"
        case .vo2Max: return "ml/(kg·min)"
        case .bloodPressure: return "mmHg"
        case .bloodGlucose: return "mmol/L"
        case .bodyTemperature: return "°C"
        case .weight, .leanBodyMass: return "kg"
        case .water: return "ml"
        case .caffeine: return "mg"
        case .workouts, .sleep, .mindfulness, .menstruation: return nil
        }
    }

    /// False for what only the device computes.
    public var isWritable: Bool {
        switch self {
        case .exerciseMinutes, .walkingHeartRate, .heartRateVariability: return false
        default: return true
        }
    }

    /// Those of `names` this shell knows, in the catalog's order.
    public static func named(_ names: [String]) -> [HealthType] {
        let names = Set(names)
        return allCases.filter { names.contains($0.rawValue) }
    }
}

public enum SleepStage: String, CaseIterable, Sendable {
    /// In bed, asleep or not.
    case inBed = "in-bed"
    /// Asleep, in no known stage.
    case asleep
    case awake
    /// What HealthKit calls core sleep.
    case light
    case deep
    case rem
}

public enum MenstrualFlow: String, CaseIterable, Sendable {
    case unspecified, light, medium, heavy, none
}

/// What a workout was, as far as both phone systems know it by one name; any
/// other is `other`, never an error.
public enum WorkoutActivity: String, CaseIterable, Sendable {
    case walking, running, cycling, hiking, swimming, rowing, elliptical, stairs, strength, yoga, pilates, hiit, dance
    case other
}

/// What a record holds besides its time.
public enum HealthValue: Equatable, Sendable {
    /// In the unit of its type.
    case number(Double)
    case pressure(systolic: Double, diastolic: Double)
    case sleep(SleepStage)
    /// `cycleStart` is nil where the store does not say.
    case flow(MenstrualFlow, cycleStart: Bool?)
    case workout(WorkoutActivity)
    /// The period alone.
    case period

    /// Nil unless both halves could be read: nobody measured the other as 0.
    public static func pressure(read systolic: Double?, _ diastolic: Double?) -> HealthValue? {
        guard let systolic, let diastolic else { return nil }
        return .pressure(systolic: systolic, diastolic: diastolic)
    }

    var json: [String: Any] {
        switch self {
        case .number(let value): return ["value": Health.rounded(value)]
        case .pressure(let systolic, let diastolic):
            return ["systolic": Health.rounded(systolic), "diastolic": Health.rounded(diastolic)]
        case .sleep(let stage): return ["stage": stage.rawValue]
        case .flow(let flow, let cycleStart):
            return ["flow": flow.rawValue, "cycleStart": cycleStart ?? NSNull()]
        case .workout(let activity): return ["activity": activity.rawValue]
        case .period: return [:]
        }
    }
}

/// A record to write (`hatch.native.health.write`).
public struct HealthEntry: Equatable, Sendable {
    public let start: Date
    /// The same as `start` for what has a moment.
    public let end: Date
    public let value: HealthValue
}

/// A record of the device's store.
public struct HealthSample: Equatable, Sendable {
    public let id: String
    public let start: Date
    public let end: Date
    /// Nil where the user lets Hatch read only a part of it. No App gets such
    /// a record, but a page counts it.
    public let value: HealthValue?
    /// The app or device it comes from, in words.
    public let source: String
    /// The App that wrote it through this client.
    public let app: String?
    /// Its time without the pauses of a workout, in order.
    public let active: [Range<Date>]

    public init(
        id: String, start: Date, end: Date, value: HealthValue?, source: String, app: String? = nil,
        active: [Range<Date>]? = nil
    ) {
        self.id = id
        self.start = start
        self.end = end
        self.value = value
        self.source = source
        self.app = app
        self.active = active ?? (start < end ? [start..<end] : [])
    }

    /// As the App `appId` reads it.
    public func json(_ type: HealthType, for appId: String) -> [String: Any] {
        var out = value?.json ?? [:]
        out["id"] = id
        out["start"] = Health.milliseconds(start)
        out["end"] = Health.milliseconds(end)
        out["source"] = source
        out["own"] = app == appId
        // Phones measure it by formulas whose numbers must not be compared.
        if type == .heartRateVariability { out["measure"] = "sdnn" }
        if type.kind == .workout { out["minutes"] = Health.rounded(HealthDay.covered(active) / 60) }
        return out
    }
}

/// What a day of a type comes to; which one its `kind` says.
public enum HealthTotal: Equatable, Sendable {
    case sum(Double)
    case spread(min: Double, max: Double, average: Double)
    case average(Double)
    case pressure(systolic: Double, diastolic: Double)
    case sleep(SleepTotal)

    var json: [String: Any] {
        switch self {
        case .sum(let sum): return ["sum": Health.rounded(sum)]
        case .spread(let min, let max, let average):
            return ["min": Health.rounded(min), "max": Health.rounded(max), "average": Health.rounded(average)]
        case .average(let average): return ["average": Health.rounded(average)]
        case .pressure(let systolic, let diastolic):
            return HealthValue.pressure(systolic: systolic, diastolic: diastolic).json
        case .sleep(let total): return total.json
        }
    }
}

/// `invalid_argument` and the like, as a health call answers it.
public enum Health {
    public static let capability = "health"
    public static let maxDays = 366
    public static let maxPage = 1000
    static let defaultPage = 100
    public static let maxEntries = 500
    /// The longest period one record may have.
    static let longest: TimeInterval = 24 * 60 * 60
    /// How far the App's clock may be ahead.
    static let ahead: TimeInterval = 60

    /// Conversions between units leave digits nobody measured.
    static func rounded(_ value: Double) -> Double { (value * 10_000).rounded() / 10_000 }

    public static func milliseconds(_ date: Date) -> Int { Int((date.timeIntervalSince1970 * 1000).rounded()) }

    static func wrong(_ message: String) -> PlatformError { PlatformError(code: "invalid_argument", message: message) }

    // MARK: - Arguments

    private static func given(_ args: [String: Any], _ name: String) -> Any? {
        args[name].flatMap { $0 is NSNull ? nil : $0 }
    }

    private static func number(_ value: Any?) -> Double? {
        guard let value, !JSON.isBool(value), let number = value as? NSNumber, number.doubleValue.isFinite else {
            return nil
        }
        return number.doubleValue
    }

    private static func whole(_ value: Any?) -> Int? { number(value).flatMap { Int(exactly: $0) } }

    private static func moment(_ value: Any?, _ name: String) throws -> Date {
        guard let milliseconds = whole(value), (0...9_007_199_254_740_991).contains(milliseconds) else {
            throw wrong("\(name) is a time in Unix milliseconds.")
        }
        return Date(timeIntervalSince1970: Double(milliseconds) / 1000)
    }

    /// The type a call names.
    public static func type(_ args: [String: Any]) throws -> HealthType {
        guard let name = given(args, "type") as? String, let type = HealthType(rawValue: name) else {
            throw PlatformError(code: "type_unsupported", message: "This app does not know that type of health data.")
        }
        return type
    }

    /// The days `daily` asks for: the last `days`, today included, or those
    /// `from` to `to`, both included.
    public static func days(_ args: [String: Any], of type: HealthType, now: Date, zone: TimeZone) throws -> [HealthDay] {
        guard type.kind != .flow else { throw wrong("\(type.rawValue) has no daily value: read its samples.") }
        let from = given(args, "from")
        let to = given(args, "to")
        if let value = given(args, "days") {
            guard let count = whole(value), (1...maxDays).contains(count), from == nil, to == nil else {
                throw wrong("daily takes days, 1 to \(maxDays), or from and to.")
            }
            let today = HealthDay.number(of: now, in: zone)
            return ((today - count + 1)...today).map { HealthDay($0, of: type, in: zone) }
        }
        guard let first = (from as? String).flatMap(HealthDay.number(named:)),
            let last = (to as? String).flatMap(HealthDay.number(named:)), first <= last, last - first < maxDays
        else { throw wrong("daily takes from and to as YYYY-MM-DD, at most \(maxDays) days.") }
        return (first...last).map { HealthDay($0, of: type, in: zone) }
    }

    /// What `samples` asks for: the records that start from `from` up to
    /// `to`, `to` itself not included.
    public struct Page: Equatable, Sendable {
        public let from: Date
        public let to: Date
        public let limit: Int
        /// Those that start at `from` and were in an earlier page.
        public let seen: Set<String>

        /// The page of `found`, which has the first `limit + seen.count + 1`
        /// records from `from` in the order of their start, and where the
        /// next one begins. Records without a value count and are left out, so
        /// that a page may have fewer than `limit`, or none, and yet a next one.
        public func cut(_ found: [HealthSample]) -> (samples: [HealthSample], next: String?) {
            let fresh = found.filter { !seen.contains($0.id) }
            let page = Array(fresh.prefix(limit))
            let samples = page.filter { $0.value != nil }
            guard fresh.count > limit, let last = page.last else { return (samples, nil) }
            let same = page.filter { $0.start == last.start }.map(\.id) + (last.start == from ? Array(seen) : [])
            return (samples, "\(last.start.timeIntervalSinceReferenceDate)/" + same.sorted().joined(separator: ","))
        }
    }

    public static func page(_ args: [String: Any], now: Date) throws -> Page {
        let from = try moment(given(args, "from"), "from")
        let to = try given(args, "to").map { try moment($0, "to") } ?? now
        guard from <= to else { throw wrong("from is after to.") }
        var limit = defaultPage
        if let value = given(args, "limit") {
            guard let count = whole(value), (1...maxPage).contains(count) else {
                throw wrong("limit is 1 to \(maxPage).")
            }
            limit = count
        }
        guard let cursor = given(args, "cursor") else { return Page(from: from, to: to, limit: limit, seen: []) }
        let parts = (cursor as? String)?.split(separator: "/", omittingEmptySubsequences: false) ?? []
        guard parts.count == 2, let start = Double(parts[0]), start.isFinite, !parts[1].isEmpty else {
            throw wrong("That is no cursor samples answered with.")
        }
        let at = Date(timeIntervalSinceReferenceDate: start)
        guard at >= from, at <= to else { throw wrong("The cursor belongs to another from and to.") }
        return Page(from: at, to: to, limit: limit, seen: Set(parts[1].split(separator: ",").map(String.init)))
    }

    /// The ids `remove` names.
    public static func ids(_ args: [String: Any]) throws -> [String] {
        guard let ids = given(args, "ids") as? [String], (1...maxEntries).contains(ids.count) else {
            throw wrong("remove takes 1 to \(maxEntries) ids.")
        }
        return ids
    }

    /// The records `write` is given.
    public static func entries(_ args: [String: Any], of type: HealthType, now: Date) throws -> [HealthEntry] {
        guard let list = given(args, "samples") as? [[String: Any]], (1...maxEntries).contains(list.count) else {
            throw wrong("write takes 1 to \(maxEntries) samples.")
        }
        return try list.map { try entry($0, of: type, now: now) }
    }

    private static func entry(_ args: [String: Any], of type: HealthType, now: Date) throws -> HealthEntry {
        let start: Date
        let end: Date
        switch type.kind {
        case .intake, .reading, .level, .pressure:
            start = try moment(given(args, "at"), "at")
            end = start
        case .amount, .period, .workout, .sleep, .flow:
            start = try moment(given(args, "start"), "start")
            end = try moment(given(args, "end"), "end")
            guard start < end, end.timeIntervalSince(start) <= longest else {
                throw wrong("A sample of \(type.rawValue) ends after it starts, at most 24 hours later.")
            }
        }
        guard end <= now.addingTimeInterval(ahead) else { throw wrong("A sample cannot be in the future.") }
        return HealthEntry(start: start, end: end, value: try value(args, of: type))
    }

    private static func value(_ args: [String: Any], of type: HealthType) throws -> HealthValue {
        func one<Value: RawRepresentable & CaseIterable>(_ name: String, _: Value.Type) throws -> Value
        where Value.RawValue == String {
            guard let value = (given(args, name) as? String).flatMap(Value.init(rawValue:)) else {
                throw wrong("\(name) is one of: \(Value.allCases.map(\.rawValue).joined(separator: ", ")).")
            }
            return value
        }
        func amount(_ name: String) throws -> Double {
            guard let value = number(given(args, name)), value >= 0, type.unit != "%" || value <= 100,
                type.unit != "count" || value == value.rounded()
            else { throw wrong("\(name) is a number of \(type.rawValue) in \(type.unit ?? "").") }
            return value
        }
        switch type.kind {
        case .amount, .intake, .reading, .level: return .number(try amount("value"))
        case .pressure: return .pressure(systolic: try amount("systolic"), diastolic: try amount("diastolic"))
        case .period: return .period
        case .workout:
            guard let activity = given(args, "activity") else { return .workout(.other) }
            guard let name = activity as? String else { throw wrong("activity is the name of one.") }
            return .workout(WorkoutActivity(rawValue: name) ?? .other)
        case .sleep: return .sleep(try one("stage", SleepStage.self))
        case .flow:
            guard let cycleStart = given(args, "cycleStart"), JSON.isBool(cycleStart) else {
                throw wrong("cycleStart is true or false.")
            }
            return .flow(try one("flow", MenstrualFlow.self), cycleStart: cycleStart as? Bool)
        }
    }
}
