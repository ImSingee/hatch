import XCTest

@testable import HatchShellCore

/// The one background refresh serves the Apps' tasks and the question
/// whether Apps with alarms still may have them.
final class StandingScheduleTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_798_192_800)

    private func wake(_ tasks: TimeInterval?, keeps: Bool?, checked: TimeInterval?) -> TimeInterval? {
        StandingSchedule.wake(
            tasks: tasks.map(now.addingTimeInterval), keeps: keeps, checked: checked.map(now.addingTimeInterval), now: now
        )?.timeIntervalSince(now)
    }

    func testTheRefreshComesForWhicheverIsFirst() {
        let every = StandingSchedule.every
        XCTAssertNil(wake(nil, keeps: false, checked: nil))
        XCTAssertEqual(wake(900, keeps: false, checked: nil), 900)
        XCTAssertEqual(wake(nil, keeps: true, checked: -60), every - 60)
        XCTAssertEqual(wake(900, keeps: true, checked: -60), 900)
        XCTAssertEqual(wake(every * 2, keeps: true, checked: -60), every - 60)
        // Alarms that cannot be read now may be there.
        XCTAssertEqual(wake(nil, keeps: nil, checked: -60), every - 60)
    }

    func testItIsDueWithAlarmsAloneAndNotForeverAfterTheClockWentBack() {
        XCTAssertTrue(StandingSchedule.isDue(keeps: true, checked: nil, now: now))
        XCTAssertTrue(
            StandingSchedule.isDue(keeps: true, checked: now.addingTimeInterval(-StandingSchedule.every), now: now))
        XCTAssertFalse(StandingSchedule.isDue(keeps: true, checked: now.addingTimeInterval(-60), now: now))
        XCTAssertTrue(StandingSchedule.isDue(keeps: true, checked: now.addingTimeInterval(86_400), now: now))
        XCTAssertFalse(StandingSchedule.isDue(keeps: false, checked: nil, now: now))
    }
}
