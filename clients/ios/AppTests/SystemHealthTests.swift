import HatchAppCore
import HealthKit
import XCTest

@testable import Hatch

/// What HealthKit's own objects become. Making them needs no permission.
@MainActor
final class SystemHealthTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_800_000_000)

    private func at(_ minutes: Double) -> Date { start.addingTimeInterval(minutes * 60) }

    private func ride(_ events: [(HKWorkoutEventType, Double)]) -> HKWorkout {
        HKWorkout(
            activityType: .cycling, start: start, end: at(120),
            workoutEvents: events.map {
                HKWorkoutEvent(type: $0.0, dateInterval: DateInterval(start: at($0.1), duration: 0), metadata: nil)
            }, totalEnergyBurned: nil, totalDistance: nil, metadata: nil)
    }

    func testAWorkoutIsAsLongAsHealthKitSays() {
        for (events, minutes) in [
            ([], 120), ([(.pause, 30), (.resume, 75)], 75), ([(.pause, 90)], 90),
            // The watch's own guess, which HealthKit does not count.
            ([(.motionPaused, 30), (.motionResumed, 75)], 120),
            ([(.pause, 30), (.motionPaused, 40), (.resume, 60), (.motionResumed, 75)], 90),
        ] as [([(HKWorkoutEventType, Double)], Double)] {
            let workout = ride(events)
            XCTAssertEqual(workout.duration / 60, minutes, "HealthKit")
            let record = SystemHealth.record(workout, .workouts)
            XCTAssertEqual(record.json(.workouts, for: "")["minutes"] as? Double, minutes)
        }
        let told = HKWorkout(
            activityType: .running, start: start, end: at(60), duration: 45 * 60, totalEnergyBurned: nil,
            totalDistance: nil, metadata: nil)
        XCTAssertEqual(SystemHealth.record(told, .workouts).active, [start..<at(45)])
    }

    func testDancesOfEveryAgeAreDances() {
        for (raw, name) in [(14, "dance"), (77, "dance"), (78, "dance"), (1, "other")] as [(UInt, String)] {
            let workout = HKWorkout(activityType: HKWorkoutActivityType(rawValue: raw)!, start: start, end: at(30))
            XCTAssertEqual(SystemHealth.record(workout, .workouts).value, .workout(WorkoutActivity(rawValue: name)!))
        }
    }

    func testASheetThatGoesWithoutAnAnswerIsNoFailure() async throws {
        for code in [HKError.Code.errorUserCanceled, .errorAuthorizationNotDetermined] {
            try await SystemHealth.asking { throw HKError(code) }
        }
        for (code, expected) in [
            (.errorDatabaseInaccessible, "device_locked"), (.errorHealthDataRestricted, "unavailable"),
            (.errorAuthorizationDenied, "not_allowed"),
        ] as [(HKError.Code, String)] {
            do {
                try await SystemHealth.asking { throw HKError(code) }
                XCTFail(expected)
            } catch let error as PlatformError {
                XCTAssertEqual(error.code, expected)
            }
        }
    }
}
