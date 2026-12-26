import AlarmKit
import HatchAppCore
import XCTest

@testable import Hatch

/// What AlarmKit is given for an App's alarm.
@MainActor
final class SystemAlarmsTests: XCTestCase {
    @available(iOS 26.0, *)
    private func schedule(_ args: [String: Any]) throws -> AlarmKit.Alarm.Schedule? {
        SystemAlarms.schedule(try HatchAppCore.Alarm.read(args.merging(["id": "a", "title": "Tea"]) { $1 }))
    }

    func testAMomentStaysAndATimeOfDayMovesWithTheZone() throws {
        guard #available(iOS 26.0, *) else { throw XCTSkip("AlarmKit needs iOS 26.") }
        XCTAssertEqual(
            try schedule(["at": 1_798_192_800_000]), .fixed(Date(timeIntervalSince1970: 1_798_192_800)))
        XCTAssertEqual(
            try schedule(["time": "07:05"]), .relative(.init(time: .init(hour: 7, minute: 5), repeats: .never)))
        XCTAssertEqual(
            try schedule(["time": "23:59", "weekdays": [7, 1]]),
            .relative(.init(time: .init(hour: 23, minute: 59), repeats: .weekly([.monday, .sunday]))))
    }

    /// The system says that one rings, not since when.
    func testWhatRingsCameDueAtItsLastTime() throws {
        guard #available(iOS 26.0, *) else { throw XCTSkip("AlarmKit needs iOS 26.") }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let now = Date(timeIntervalSince1970: 1_798_192_800)  // 10:00 UTC
        func due(_ args: [String: Any]) throws -> TimeInterval {
            now.timeIntervalSince(SystemAlarms.due(try schedule(args), by: now, in: calendar))
        }
        XCTAssertEqual(try due(["at": 1_798_192_740_000]), 60)
        XCTAssertEqual(try due(["time": "09:58", "weekdays": [5]]), 120)
        XCTAssertEqual(try due(["time": "10:01"]), 24 * 3600 - 60)
    }

    /// The App chose the words: they are never the app's own, nor a format.
    func testATitleIsShownAsItIs() throws {
        guard #available(iOS 26.0, *) else { throw XCTSkip("AlarmKit needs iOS 26.") }
        for title in ["cancel", "100% %@ %d", "Notes: **Tea** 茶"] {
            XCTAssertEqual(String(localized: SystemAlarms.text(title)), title)
        }
    }
}
