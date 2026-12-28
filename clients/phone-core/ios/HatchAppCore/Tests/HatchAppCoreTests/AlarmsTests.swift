import XCTest

@testable import HatchAppCore

/// The shared cases (`clients/phone-core/fixtures/alarms`), which every shell's
/// core runs.
final class AlarmsTests: XCTestCase {
    private func cases(_ name: String) throws -> [[String: Any]] {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().appendingPathComponent("../../../../fixtures/alarms/schedule.json")
        let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any]
        let cases = try XCTUnwrap(fixture?[name] as? [[String: Any]])
        XCTAssertGreaterThan(cases.count, 5, name)
        return cases
    }

    private func zone(_ entry: [String: Any]) throws -> TimeZone {
        try XCTUnwrap(TimeZone(identifier: XCTUnwrap(entry["zone"] as? String)))
    }

    private func record(_ value: Any?) throws -> AlarmRecord? {
        guard let value = value as? [String: Any] else { return nil }
        return try JSONDecoder().decode(AlarmRecord.self, from: JSONSerialization.data(withJSONObject: value))
    }

    func testWhatAnAppMaySet() throws {
        for entry in try cases("read") {
            let name = try XCTUnwrap(entry["name"] as? String)
            let args = try XCTUnwrap(entry["args"] as? [String: Any])
            guard let expected = entry["expected"] as? [String: Any] else {
                XCTAssertThrowsError(try Alarm.read(args), name) {
                    XCTAssertEqual(($0 as? PlatformError)?.code, "invalid_argument", name)
                }
                continue
            }
            XCTAssertEqual(try Alarm.read(args).json as NSDictionary, expected as NSDictionary, name)
        }
    }

    func testWhenANewOneRings() throws {
        for entry in try cases("first") {
            let name = try XCTUnwrap(entry["name"] as? String)
            let expected = entry["expected"] as? [String: Any]
            let first = AlarmRecord.first(
                try Alarm.read(XCTUnwrap(entry["alarm"] as? [String: Any])), now: try XCTUnwrap(entry["now"] as? Int),
                zone: try zone(entry))
            XCTAssertEqual(first?.next, expected?["next"] as? Int, name)
            XCTAssertEqual(first?.day, expected?["day"] as? String, name)
        }
    }

    func testWhatBecomesOfAKeptOne() throws {
        for entry in try cases("settle") {
            let name = try XCTUnwrap(entry["name"] as? String)
            let expected = try XCTUnwrap(entry["expected"] as? [String: Any])
            let settled = try XCTUnwrap(record(entry["record"]))
                .settle(now: XCTUnwrap(entry["now"] as? Int), zone: zone(entry))
            XCTAssertEqual(settled.keeps, try record(expected["keeps"]), name)
            XCTAssertEqual(settled.rings, expected["rings"] as? Bool, name)
            XCTAssertEqual(settled.missed, expected["missed"] as? Int, name)
        }
    }
}
