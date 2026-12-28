import XCTest

@testable import HatchAppCore

/// The shared cases (`clients/phone-core/fixtures/health`), which every shell's
/// core runs, and the pages of `samples`, whose cursor is this shell's own.
final class HealthTests: XCTestCase {
    private func fixture() throws -> [String: Any] {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().appendingPathComponent("../../../../fixtures/health/health.json")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    }

    private func cases(_ name: String) throws -> [(String, [String: Any])] {
        let cases = try XCTUnwrap(fixture()[name] as? [[String: Any]])
        XCTAssertGreaterThan(cases.count, 3, name)
        return try cases.map { (try XCTUnwrap($0["name"] as? String), $0) }
    }

    private func date(_ value: Any?) throws -> Date {
        try XCTUnwrap(ISO8601DateFormatter().date(from: XCTUnwrap(value as? String)))
    }

    private func type(_ entry: [String: Any]) throws -> HealthType { try Health.type(entry) }

    private func assertRefused<T>(_ name: String, _ call: @autoclosure () throws -> T) {
        XCTAssertThrowsError(try call(), name) {
            XCTAssertEqual(($0 as? PlatformError)?.code, "invalid_argument", name)
        }
    }

    func testTheTypes() throws {
        let types = try XCTUnwrap(fixture()["types"] as? [String: [String: Any]])
        XCTAssertEqual(Set(types.keys), Set(HealthType.allCases.map(\.rawValue)))
        XCTAssertEqual(WorkoutActivity.allCases.map(\.rawValue), try fixture()["activities"] as? [String])
        for type in HealthType.allCases {
            let expected = try XCTUnwrap(types[type.rawValue])
            XCTAssertEqual(type.kind.rawValue, expected["kind"] as? String, type.rawValue)
            XCTAssertEqual(type.unit, expected["unit"] as? String, type.rawValue)
            XCTAssertEqual(type.isWritable, expected["writable"] as? Bool, type.rawValue)
        }
    }

    func testTheDays() throws {
        for (name, entry) in try cases("days") {
            let args = try XCTUnwrap(entry["args"] as? [String: Any])
            let zone = try XCTUnwrap(TimeZone(identifier: XCTUnwrap(entry["zone"] as? String)))
            let days = { try Health.days(args, of: self.type(entry), now: self.date(entry["now"]), zone: zone) }
            guard let expected = entry["expected"] as? [[String: Any]] else {
                assertRefused(name, try days())
                continue
            }
            XCTAssertEqual(try days().map(\.name), expected.map { $0["day"] as? String }, name)
            XCTAssertEqual(try days().map(\.start), try expected.map { try date($0["start"]) }, name)
            XCTAssertEqual(try days().map(\.end), try expected.map { try date($0["end"]) }, name)
        }
    }

    func testWhatAnAppMayWrite() throws {
        let now = try XCTUnwrap(fixture()["entriesNow"] as? Double)
        for (name, entry) in try cases("entries") {
            let args = ["samples": [try XCTUnwrap(entry["sample"] as? [String: Any])]]
            let read = {
                try Health.entries(args, of: self.type(entry), now: Date(timeIntervalSince1970: now / 1000))
            }
            guard let expected = entry["expected"] as? [String: Any] else {
                assertRefused(name, try read())
                continue
            }
            let written = try XCTUnwrap(try read().first)
            var json = written.value.json
            json["start"] = Health.milliseconds(written.start)
            json["end"] = Health.milliseconds(written.end)
            XCTAssertEqual(json as NSDictionary, expected as NSDictionary, name)
        }
    }

    func testTheMinutesPeriodsCover() throws {
        let day = try XCTUnwrap(
            Health.days(["from": "2027-03-10", "to": "2027-03-10"], of: .mindfulness, now: Date(), zone: TimeZone(secondsFromGMT: 0)!).first)
        for (name, entry) in try cases("covered") {
            let samples = try XCTUnwrap(entry["periods"] as? [[String]]).map {
                sample("", try date($0[0]), try date($0[1]), .period)
            }
            let total = HealthDay.covered([day], by: samples)[0]
            XCTAssertEqual(total, (entry["expected"] as? Double).map(HealthTotal.sum), name)
        }
    }

    func testTheTimeOfAWorkoutWithoutItsPauses() throws {
        let day = try XCTUnwrap(
            Health.days(["from": "2027-03-10", "to": "2027-03-10"], of: .workouts, now: Date(), zone: TimeZone(secondsFromGMT: 0)!).first)
        for (name, entry) in try cases("workouts") {
            let start = try date(entry["start"])
            let end = try date(entry["end"])
            let minutes = try XCTUnwrap(entry["minutes"] as? Double)
            let events = try XCTUnwrap(entry["events"] as? [[String]]).map { (at: try date($0[1]), begins: $0[0] == "pause") }
            let active = HealthDay.active(start, end, pauses: events, lasting: minutes * 60)
            let expected = try XCTUnwrap(entry["active"] as? [[String]]).map { try date($0[0])..<date($0[1]) }
            XCTAssertEqual(active, expected, name)
            let record = sample("a", start, end, .workout(.cycling), active: active)
            XCTAssertEqual(record.json(.workouts, for: "")["minutes"] as? Double, minutes, name)
            // Another device recorded the first hour, without a pause.
            let other = sample("b", start, start.addingTimeInterval(3600), .workout(.cycling))
            XCTAssertEqual(HealthDay.covered([day], by: [record]), [.sum(minutes)], name)
            XCTAssertEqual(
                HealthDay.covered([day], by: [record, other]), [.sum(name.hasPrefix("a pause") ? 105 : max(minutes, 60))], name)
        }
    }

    func testTheMinutesOfANight() throws {
        for (name, entry) in try cases("sleep") {
            let named = entry["day"] as? String ?? "2027-03-10"
            let zone = try XCTUnwrap(TimeZone(identifier: entry["zone"] as? String ?? "UTC"))
            let day = try XCTUnwrap(
                Health.days(["from": named, "to": named], of: .sleep, now: Date(), zone: zone).first)
            let samples = try XCTUnwrap(entry["samples"] as? [[String: Any]]).map {
                let stage = try XCTUnwrap(SleepStage(rawValue: XCTUnwrap($0["stage"] as? String)))
                return sample(
                    "", try date($0["start"]), try date($0["end"]), .sleep(stage),
                    source: try XCTUnwrap($0["source"] as? String))
            }
            // Whatever order the store has them in.
            for samples in [samples, samples.reversed()] {
                XCTAssertEqual(
                    SleepTotal.of(samples, in: day)?.json as NSDictionary?, entry["expected"] as? NSDictionary, name)
            }
        }
    }

    func testADayHasNoPartOfAStep() throws {
        let days = try Health.days(["days": 2], of: .steps, now: Date(), zone: .current)
        let totals: [HealthTotal?] = [.sum(11.93), nil]
        XCTAssertEqual(HealthDay.json(days, totals, of: .steps).map { $0["sum"] as? Double }, [12])
        XCTAssertEqual(HealthDay.json(days, totals, of: .distance).map { $0["sum"] as? Double }, [11.93])
    }

    func testPagesGiveEveryRecordOnce() throws {
        let from = Date(timeIntervalSince1970: 1_800_000_000)
        // Several start at once, more than a page of them; HealthKit's dates
        // have parts of a millisecond.
        let starts = [0, 1.000123, 1.000123, 1.000123, 1.000123, 1.000123, 2, 3.5]
        let store = starts.enumerated().map { index, seconds in
            sample("id\(index)", from.addingTimeInterval(seconds), from.addingTimeInterval(9), .number(1))
        }
        var args: [String: Any] = ["from": 1_800_000_000_000, "to": 1_800_000_010_000, "limit": 2]
        var ids: [String] = []
        for _ in 0..<10 {
            let page = try Health.page(args, now: from.addingTimeInterval(60))
            let found = store.filter { $0.start >= page.from && $0.start < page.to }.prefix(page.limit + page.seen.count + 1)
            let cut = page.cut(Array(found))
            ids += cut.samples.map(\.id)
            guard let next = cut.next else { break }
            args["cursor"] = next
        }
        XCTAssertEqual(ids, store.map(\.id))
    }

    /// The user lets Hatch read one half of a blood pressure only.
    func testARecordReadInPartIsLeftOutAndEndsNoPages() throws {
        XCTAssertNil(HealthValue.pressure(read: 118, nil))
        XCTAssertNil(HealthValue.pressure(read: nil, 76))
        XCTAssertEqual(HealthValue.pressure(read: 118, 76), .pressure(systolic: 118, diastolic: 76))
        let from = Date(timeIntervalSince1970: 1_800_000_000)
        let store = (0..<7).map { index in
            sample(
                "id\(index)", from.addingTimeInterval(Double(index)), from.addingTimeInterval(Double(index)),
                [1, 6].contains(index) ? .pressure(systolic: 118, diastolic: 76) : nil)
        }
        var args: [String: Any] = ["from": 1_800_000_000_000, "to": 1_800_000_010_000, "limit": 2]
        var pages: [[String]] = []
        for _ in 0..<10 {
            let page = try Health.page(args, now: from.addingTimeInterval(60))
            let found = store.filter { $0.start >= page.from && $0.start < page.to }.prefix(page.limit + page.seen.count + 1)
            let cut = page.cut(Array(found))
            pages.append(cut.samples.map(\.id))
            guard let next = cut.next else { break }
            args["cursor"] = next
        }
        XCTAssertEqual(pages, [["id1"], [], [], ["id6"]])
    }

    func testAPageIsRefusedWhenItMakesNoSense() {
        let now = Date(timeIntervalSince1970: 1_800_000_100)
        let from = 1_800_000_000_000
        for (name, args) in [
            "no start": [:], "backwards": ["from": from, "to": from - 1], "too many": ["from": from, "limit": 1001],
            "none": ["from": from, "limit": 0], "words for a cursor": ["from": from, "cursor": "next"],
            "a cursor of another time": ["from": from, "cursor": "0/a"],
        ] as [String: [String: Any]] {
            assertRefused(name, try Health.page(args, now: now))
        }
    }

    func testWhatTheStoreDoesNotSayIsNull() {
        XCTAssertEqual(HealthValue.flow(.light, cycleStart: nil).json as NSDictionary, ["flow": "light", "cycleStart": NSNull()])
    }

    func testARecordAsAnAppReadsIt() {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let record = sample("a", start, start, .number(5.550_01 * 1.000_001), app: "tracker")
        XCTAssertEqual(
            record.json(.bloodGlucose, for: "tracker") as NSDictionary,
            ["id": "a", "start": 1_800_000_000_000, "end": 1_800_000_000_000, "value": 5.55, "source": "Watch", "own": true])
        XCTAssertEqual(record.json(.bloodGlucose, for: "other")["own"] as? Bool, false)
    }

    private func sample(
        _ id: String, _ start: Date, _ end: Date, _ value: HealthValue?, source: String = "Watch", app: String? = nil,
        active: [Range<Date>]? = nil
    ) -> HealthSample {
        HealthSample(id: id, start: start, end: end, value: value, source: source, app: app, active: active)
    }
}
