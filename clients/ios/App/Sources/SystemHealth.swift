import HatchAppCore
import HatchShellCore
import HealthKit

/// The health data of who holds the device, in HealthKit (`docs/health.md`,
/// "iOS"). To it all Apps are one app, Hatch: which App wrote a record is in
/// the record's metadata.
@MainActor
final class SystemHealth: HealthStore {
    private static let appKey = "hatch.app"
    /// Names a record made of several samples, which HealthKit deletes one
    /// by one.
    private static let recordKey = "hatch.record"

    /// False on a Mac, on an iPad before iPadOS 17, and in the app of one App
    /// that was made without its entitlement.
    static let isAvailable =
        HKHealthStore.isHealthDataAvailable()
        && Bundle.main.object(forInfoDictionaryKey: "HatchHealth") as? String == "YES"

    private let store = HKHealthStore()

    // MARK: - What the user lets Hatch use

    func access(reading: [HealthType], writing: [HealthType]) async throws -> HealthAccess {
        try await Self.naming {
            let read = Set<HKObjectType>(reading.flatMap(Self.parts))
            let share = Set(writing.flatMap(Self.parts))
            let request =
                read.isEmpty && share.isEmpty
                ? .unnecessary : try await store.statusForAuthorizationRequest(toShare: share, read: read)
            let states = writing.map { type -> (HealthType, HealthAccess.Writing) in
                let parts = Self.parts(type).map(store.authorizationStatus)
                if parts.contains(.sharingDenied) { return (type, .refused) }
                return (type, parts.allSatisfy { $0 == .sharingAuthorized } ? .allowed : .notAsked)
            }
            return HealthAccess(
                asked: request == .unnecessary, writing: Dictionary(uniqueKeysWithValues: states),
                readableFrom: try await readableFrom(reading))
        }
    }

    /// Since iOS 27 the user may let an app read only recent data.
    private func readableFrom(_ types: [HealthType]) async throws -> [HealthType: Date] {
        guard #available(iOS 27.0, *), !types.isEmpty else { return [:] }
        let dates = try await store.earliestAuthorizedSampleDate(for: Set(types.flatMap(Self.parts)))
        return Dictionary(
            uniqueKeysWithValues: types.compactMap { type in
                Self.parts(type).compactMap { dates[$0] }.max().map { (type, $0) }
            })
    }

    func ask(reading: [HealthType], writing: [HealthType]) async throws {
        try await Self.asking {
            try await store.requestAuthorization(
                toShare: Set(writing.flatMap(Self.parts)), read: Set(reading.flatMap(Self.parts)))
        }
    }

    /// A sheet that went without an answer is no failure: `access` says that
    /// the user was not asked.
    static func asking(_ sheet: () async throws -> Void) async throws {
        try await naming {
            do {
                try await sheet()
            } catch let error as HKError
                where [.errorUserCanceled, .errorAuthorizationNotDetermined].contains(error.code)
            {}
        }
    }

    // MARK: - Reading

    func totals(_ type: HealthType, _ days: [HealthDay]) async throws -> [HealthTotal?] {
        if type.kind == .pressure {
            let systolic = try await statistics(Self.systolic, .discreteAverage, days)
            let diastolic = try await statistics(Self.diastolic, .discreteAverage, days)
            return zip(systolic, diastolic).map { systolic, diastolic in
                guard let systolic = systolic?.averageQuantity(), let diastolic = diastolic?.averageQuantity() else {
                    return nil
                }
                return .pressure(
                    systolic: systolic.doubleValue(for: Self.pressure),
                    diastolic: diastolic.doubleValue(for: Self.pressure))
            }
        }
        guard let measure = Measure(type) else { return days.map { _ in nil } }
        let options: HKStatisticsOptions
        switch type.kind {
        case .amount, .intake: options = .cumulativeSum
        case .reading: options = [.discreteMin, .discreteMax, .discreteAverage]
        default: options = .discreteAverage
        }
        return try await statistics(measure.type, options, days).map { day in
            if let sum = day?.sumQuantity() { return .sum(measure.number(sum)) }
            guard let average = day?.averageQuantity().map(measure.number) else { return nil }
            guard let min = day?.minimumQuantity(), let max = day?.maximumQuantity() else { return .average(average) }
            return .spread(min: measure.number(min), max: measure.number(max), average: average)
        }
    }

    private func statistics(_ type: HKQuantityType, _ options: HKStatisticsOptions, _ days: [HealthDay]) async throws
        -> [HKStatistics?]
    {
        // A midnight every zone has: the clocks may skip the one `days` begin
        // at.
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        guard let first = days.first, let last = days.last,
            let anchor = calendar.date(from: DateComponents(year: 2001, month: 1, day: 1))
        else { return [] }
        return try await Self.naming {
            // Without its calendar and zone, HealthKit loses the days its
            // service takes to begin at another hour than this process.
            let day = DateComponents(calendar: calendar, timeZone: .current, day: 1)
            let found: HKStatisticsCollection? = try await withCheckedThrowingContinuation { answer in
                let query = HKStatisticsCollectionQuery(
                    quantityType: type, quantitySamplePredicate: Self.touching(first.start, last.end),
                    options: options, anchorDate: anchor, intervalComponents: day)
                query.initialResultsHandler = { _, found, error in
                    if let error { answer.resume(throwing: error) } else { answer.resume(returning: found) }
                }
                store.execute(query)
            }
            // Noon: an hour the clocks skip or repeat is nowhere near.
            return days.map { found?.statistics(for: $0.start.addingTimeInterval(12 * 3600)) }
        }
    }

    func records(_ type: HealthType, touching from: Date, _ to: Date) async throws -> [HealthSample] {
        try await records(type, Self.touching(from, to), limit: nil, .forward)
    }

    func records(_ type: HealthType, from: Date, to: Date, limit: Int) async throws -> [HealthSample] {
        let key = HKPredicateKeyPathStartDate
        let starts = NSPredicate(format: "%K >= %@ AND %K < %@", key, from as NSDate, key, to as NSDate)
        return try await records(type, starts, limit: limit, .forward)
    }

    func latest(_ type: HealthType, limit: Int) async throws -> [HealthSample] {
        try await records(type, nil, limit: limit, .reverse)
    }

    private static func touching(_ from: Date, _ to: Date) -> NSPredicate {
        HKQuery.predicateForSamples(withStart: from, end: to)
    }

    private func records(_ type: HealthType, _ predicate: NSPredicate?, limit: Int?, _ order: SortOrder) async throws
        -> [HealthSample]
    {
        let query = HKSampleQueryDescriptor(
            predicates: [.sample(type: Self.type(type), predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: order)], limit: limit)
        return try await Self.naming { try await query.result(for: store).map { Self.record($0, type) } }
    }

    static func record(_ sample: HKSample, _ type: HealthType) -> HealthSample {
        let source = sample.sourceRevision.source
        let own = source == .default()
        let record = own ? sample.metadata?[recordKey] as? String : nil
        return HealthSample(
            id: record ?? sample.uuid.uuidString, start: sample.startDate, end: sample.endDate,
            value: value(sample, type), source: source.name, app: own ? sample.metadata?[appKey] as? String : nil,
            active: (sample as? HKWorkout).map(active))
    }

    /// HealthKit takes these two for its `duration`, not `motionPaused`.
    private static func active(_ workout: HKWorkout) -> [Range<Date>] {
        let pauses = (workout.workoutEvents ?? []).filter { $0.type == .pause || $0.type == .resume }
        return HealthDay.active(
            workout.startDate, workout.endDate, pauses: pauses.map { ($0.dateInterval.start, $0.type == .pause) },
            lasting: workout.duration)
    }

    private static func value(_ sample: HKSample, _ type: HealthType) -> HealthValue? {
        switch sample {
        case let sample as HKQuantitySample:
            return Measure(type).map { .number($0.number(sample.quantity)) }
        case let sample as HKCorrelation:
            // The user allows the two apart. HealthKit then leaves out the half
            // Hatch may not read.
            func part(_ type: HKQuantityType) -> Double? {
                (sample.objects(for: type).first as? HKQuantitySample)?.quantity.doubleValue(for: pressure)
            }
            return .pressure(read: part(systolic), part(diastolic))
        case let sample as HKWorkout:
            return .workout(activities.first { $0.value.contains(sample.workoutActivityType) }?.key ?? .other)
        case let sample as HKCategorySample where type == .sleep:
            // A stage of a newer iOS is sleep all the same.
            return .sleep(stages.first { $0.value.rawValue == sample.value }?.key ?? .asleep)
        case let sample as HKCategorySample where type == .menstruation:
            return .flow(
                flows.first { $0.value == sample.value }?.key ?? .unspecified,
                cycleStart: sample.metadata?[HKMetadataKeyMenstrualCycleStart] as? Bool)
        default: return .period
        }
    }

    // MARK: - Writing

    func write(_ type: HealthType, _ entries: [HealthEntry], app: String) async throws -> [String] {
        // HealthKit ends an app that makes a sample longer than it allows.
        if let longest = Self.longest(type), entries.contains(where: { $0.end.timeIntervalSince($0.start) > longest }) {
            throw PlatformError(
                code: "invalid_argument", message: "A sample of \(type.rawValue) is at most \(Int(longest)) seconds.")
        }
        let samples = entries.map { Self.sample($0, type, app) }
        try await Self.naming { try await store.save(samples) }
        return samples.map { $0.metadata?[Self.recordKey] as? String ?? $0.uuid.uuidString }
    }

    private static func longest(_ type: HealthType) -> TimeInterval? {
        parts(type).compactMap { $0.isMaximumDurationRestricted ? $0.maximumAllowedDuration : nil }.min()
    }

    private static func sample(_ entry: HealthEntry, _ type: HealthType, _ app: String) -> HKSample {
        var metadata: [String: Any] = [appKey: app]
        switch entry.value {
        case .pressure(let high, let low):
            metadata[recordKey] = UUID().uuidString
            let parts = [(systolic, high), (diastolic, low)].map { type, number in
                HKQuantitySample(
                    type: type, quantity: HKQuantity(unit: pressure, doubleValue: number), start: entry.start,
                    end: entry.end, metadata: metadata)
            }
            return HKCorrelation(
                type: bloodPressure, start: entry.start, end: entry.end, objects: Set(parts), metadata: metadata)
        case .workout(let activity):
            return HKWorkout(
                activityType: activities[activity]?.first ?? .other, start: entry.start, end: entry.end,
                duration: entry.end.timeIntervalSince(entry.start), totalEnergyBurned: nil, totalDistance: nil,
                metadata: metadata)
        case .number(let number):
            let measure = Measure(type)!
            return HKQuantitySample(
                type: measure.type, quantity: measure.quantity(number), start: entry.start, end: entry.end,
                metadata: metadata)
        case .sleep, .flow, .period:
            var value = HKCategoryValue.notApplicable.rawValue
            if case .sleep(let stage) = entry.value { value = stages[stage]!.rawValue }
            if case .flow(let flow, let cycleStart) = entry.value {
                value = flows[flow]!
                // HealthKit takes none without it.
                metadata[HKMetadataKeyMenstrualCycleStart] = cycleStart ?? false
            }
            return HKCategorySample(
                type: Self.type(type) as! HKCategoryType, value: value, start: entry.start, end: entry.end,
                metadata: metadata)
        }
    }

    func remove(_ type: HealthType, _ ids: [String], app: String) async throws -> Int {
        let own = HKQuery.predicateForObjects(withMetadataKey: Self.appKey, allowedValues: [app])
        let named =
            type.kind == .pressure
            ? HKQuery.predicateForObjects(withMetadataKey: Self.recordKey, allowedValues: ids)
            : HKQuery.predicateForObjects(with: Set(ids.compactMap(UUID.init(uuidString:))))
        let predicate = NSCompoundPredicate(andPredicateWithSubpredicates: [own, named])
        return try await Self.naming {
            let removed = try await store.deleteObjects(of: Self.type(type), predicate: predicate)
            if type.kind == .pressure {
                for part in Self.parts(type) { _ = try await store.deleteObjects(of: part, predicate: predicate) }
            }
            return removed
        }
    }

    // MARK: - HealthKit's names

    /// A type with one number, in HealthKit's words.
    private struct Measure {
        let type: HKQuantityType
        let unit: HKUnit
        /// HealthKit counts percentages from 0 to 1.
        var scale = 1.0

        init?(_ health: HealthType) {
            func set(_ id: HKQuantityTypeIdentifier, _ unit: HKUnit) -> (HKQuantityType, HKUnit) {
                (HKQuantityType(id), unit)
            }
            let perMinute = HKUnit.count().unitDivided(by: .minute())
            let kilogram = HKUnit.gramUnit(with: .kilo)
            switch health {
            case .steps: (type, unit) = set(.stepCount, .count())
            case .distance: (type, unit) = set(.distanceWalkingRunning, .meter())
            case .cyclingDistance: (type, unit) = set(.distanceCycling, .meter())
            case .floors: (type, unit) = set(.flightsClimbed, .count())
            case .activeEnergy: (type, unit) = set(.activeEnergyBurned, .kilocalorie())
            case .restingEnergy: (type, unit) = set(.basalEnergyBurned, .kilocalorie())
            case .exerciseMinutes: (type, unit) = set(.appleExerciseTime, .minute())
            case .wheelchairPushes: (type, unit) = set(.pushCount, .count())
            case .heartRate: (type, unit) = set(.heartRate, perMinute)
            case .restingHeartRate: (type, unit) = set(.restingHeartRate, perMinute)
            case .walkingHeartRate: (type, unit) = set(.walkingHeartRateAverage, perMinute)
            case .heartRateVariability: (type, unit) = set(.heartRateVariabilitySDNN, .secondUnit(with: .milli))
            case .bloodOxygen: (type, unit) = set(.oxygenSaturation, .percent())
            case .respiratoryRate: (type, unit) = set(.respiratoryRate, perMinute)
            case .vo2Max:
                (type, unit) = set(
                    .vo2Max, .literUnit(with: .milli).unitDivided(by: kilogram.unitMultiplied(by: .minute())))
            case .bloodGlucose:
                (type, unit) = set(
                    .bloodGlucose,
                    .moleUnit(with: .milli, molarMass: HKUnitMolarMassBloodGlucose).unitDivided(by: .liter()))
            case .bodyTemperature: (type, unit) = set(.bodyTemperature, .degreeCelsius())
            case .weight: (type, unit) = set(.bodyMass, kilogram)
            case .height: (type, unit) = set(.height, .meter())
            case .bodyFat: (type, unit) = set(.bodyFatPercentage, .percent())
            case .leanBodyMass: (type, unit) = set(.leanBodyMass, kilogram)
            case .water: (type, unit) = set(.dietaryWater, .literUnit(with: .milli))
            case .energyEaten: (type, unit) = set(.dietaryEnergyConsumed, .kilocalorie())
            case .caffeine: (type, unit) = set(.dietaryCaffeine, .gramUnit(with: .milli))
            case .workouts, .bloodPressure, .sleep, .mindfulness, .menstruation: return nil
            }
            if health.unit == "%" { scale = 100 }
        }

        func number(_ quantity: HKQuantity) -> Double { quantity.doubleValue(for: unit) * scale }
        func quantity(_ number: Double) -> HKQuantity { HKQuantity(unit: unit, doubleValue: number / scale) }
    }

    private static let bloodPressure = HKCorrelationType(.bloodPressure)
    private static let systolic = HKQuantityType(.bloodPressureSystolic)
    private static let diastolic = HKQuantityType(.bloodPressureDiastolic)
    private static let pressure = HKUnit.millimeterOfMercury()

    /// What its records are.
    private static func type(_ type: HealthType) -> HKSampleType {
        switch type {
        case .workouts: return .workoutType()
        case .bloodPressure: return bloodPressure
        case .sleep: return HKCategoryType(.sleepAnalysis)
        case .mindfulness: return HKCategoryType(.mindfulSession)
        case .menstruation: return HKCategoryType(.menstrualFlow)
        default: return Measure(type)!.type
        }
    }

    /// What the user is asked about: HealthKit ends an app that asks for a
    /// correlation.
    private static func parts(_ type: HealthType) -> [HKSampleType] {
        type == .bloodPressure ? [systolic, diastolic] : [Self.type(type)]
    }

    private static let stages: [SleepStage: HKCategoryValueSleepAnalysis] = [
        .inBed: .inBed, .asleep: .asleepUnspecified, .awake: .awake, .light: .asleepCore, .deep: .asleepDeep,
        .rem: .asleepREM,
    ]

    /// `HKCategoryValueVaginalBleeding`, which iOS 18 names them.
    private static let flows: [MenstrualFlow: Int] = [.unspecified: 1, .light: 2, .medium: 3, .heavy: 4, .none: 5]

    /// The first is what an App's becomes. 14: what iOS called every dance
    /// before iOS 14, still there in old records.
    private static let activities: [WorkoutActivity: [HKWorkoutActivityType]] = [
        .walking: [.walking], .running: [.running], .cycling: [.cycling], .hiking: [.hiking], .swimming: [.swimming],
        .rowing: [.rowing], .elliptical: [.elliptical], .stairs: [.stairClimbing, .stairs],
        .strength: [.traditionalStrengthTraining, .functionalStrengthTraining], .yoga: [.yoga],
        .pilates: [.pilates], .hiit: [.highIntensityIntervalTraining],
        .dance: [.cardioDance, .socialDance, HKWorkoutActivityType(rawValue: 14)!],
    ]

    // MARK: - Failures

    static func naming<Value>(_ work: () async throws -> Value) async throws -> Value {
        do {
            return try await work()
        } catch let error as HKError {
            throw PlatformError(code: code(error.code), message: error.localizedDescription)
        }
    }

    static func code(_ code: HKError.Code) -> String {
        switch code {
        case .errorDatabaseInaccessible: return "device_locked"
        case .errorHealthDataUnavailable, .errorHealthDataRestricted: return "unavailable"
        case .errorAuthorizationDenied, .errorAuthorizationNotDetermined: return "not_allowed"
        case .errorInvalidArgument: return "invalid_argument"
        default: return "internal"
        }
    }
}
