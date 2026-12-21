import XCTest

@testable import HatchShellCore

final class WindowFoldsTests: XCTestCase {
    private func folds(_ payload: [String: Any]) -> [[String: Any]] {
        payload["folds"] as? [[String: Any]] ?? []
    }

    func testReportsEachDivisionAsTheUiReadsIt() throws {
        // An iPhone Duo's inner display open flat: the fold runs top to
        // bottom, inactive; bent part way, the same region is active.
        let flat = WindowFolds.Region(x: 415, y: 0, width: 20, height: 900, active: false)
        let payload = WindowFolds.payload([flat, WindowFolds.Region(x: 0, y: 440, width: 800, height: 0, active: true)])
        let read = folds(payload)
        XCTAssertEqual(read.count, 2)
        XCTAssertEqual(
            read[0]["bounds"] as? [String: Double], ["x": 415, "y": 0, "width": 20, "height": 900])
        XCTAssertEqual(read[0]["orientation"] as? String, "vertical")
        XCTAssertEqual(read[0]["state"] as? String, "flat")
        XCTAssertEqual(read[0]["occludes"] as? Bool, false)
        XCTAssertEqual(read[1]["orientation"] as? String, "horizontal")
        XCTAssertEqual(read[1]["state"] as? String, "halfOpened")
        // The payload is JSON the bridge can carry.
        XCTAssertTrue(JSONSerialization.isValidJSONObject(payload))
    }

    func testReportsNoFoldsWhereTheDisplayDoesNotFold() {
        XCTAssertTrue(folds(WindowFolds.payload([])).isEmpty)
        XCTAssertNotNil(WindowFolds.payload([])["folds"] as? [Any])
        XCTAssertTrue(folds(WindowFolds.Reporter().payload).isEmpty)
    }

    func testLeavesOutWhatTheUiWouldRefuse() {
        let good = WindowFolds.Region(x: 415, y: 0, width: 20, height: 900, active: false)
        var bad = [
            WindowFolds.Region(x: .nan, y: 0, width: 20, height: 900, active: false),
            WindowFolds.Region(x: 415, y: 0, width: -1, height: 900, active: false),
            WindowFolds.Region(x: 1e9, y: 0, width: 20, height: 900, active: false),
            WindowFolds.Region(x: 415, y: 0, width: .infinity, height: 900, active: false),
        ]
        bad.append(good)
        XCTAssertEqual(folds(WindowFolds.payload(bad)).count, 1)
        XCTAssertEqual(
            folds(WindowFolds.payload(Array(repeating: good, count: 12))).count, WindowFolds.maxFolds)
    }

    func testSendsAgainOnlyWhenTheFoldsChange() {
        var reporter = WindowFolds.Reporter()
        XCTAssertNotNil(reporter.hello(contractMinor: 7))
        let flat = WindowFolds.Region(x: 415, y: 0, width: 20, height: 900, active: false)
        XCTAssertTrue(reporter.read([]).changed)
        XCTAssertFalse(reporter.read([]).changed)
        XCTAssertNotNil(reporter.read([flat]).send)
        XCTAssertNil(reporter.read([flat]).send)
        // An animation's frames and rounding between reads move a region by
        // less than the half point layout works in: the same fold.
        var nudged = flat
        nudged.x = 415.2
        nudged.height = 899.8
        XCTAssertFalse(reporter.read([nudged]).changed)
        nudged.x = 415.5
        XCTAssertTrue(reporter.read([nudged]).changed)
        var bent = nudged
        bent.active = true
        let sent = reporter.read([bent]).send
        XCTAssertEqual(folds(sent ?? [:]).first?["state"] as? String, "halfOpened")
        XCTAssertEqual(
            folds(sent ?? [:]).first?["bounds"] as? [String: Double],
            ["x": 415.5, "y": 0, "width": 20, "height": 900])
        XCTAssertNotNil(reporter.read([]).send)
    }

    func testHelloGetsTheFoldsAsTheyAreThen() {
        var reporter = WindowFolds.Reporter()
        let flat = WindowFolds.Region(x: 415, y: 0, width: 20, height: 900, active: false)
        var bent = flat
        bent.active = true
        // Folds change before the UI said hello: nothing is sent, and the
        // hello carries the latest, not the first.
        XCTAssertEqual(reporter.read([flat]).changed, true)
        XCTAssertNil(reporter.read([flat]).send)
        XCTAssertNil(reporter.read([bent]).send)
        let hello = reporter.hello(contractMinor: 7)
        XCTAssertEqual(folds(hello ?? [:]).first?["state"] as? String, "halfOpened")
        // A hello before any read reports no folds yet; the first read sends.
        var fresh = WindowFolds.Reporter()
        XCTAssertTrue(folds(fresh.hello(contractMinor: 8) ?? ["folds": [1]]).isEmpty)
        XCTAssertNotNil(fresh.read([flat]).send)
    }

    func testAUiBeforeFoldsHearsNothing() {
        var reporter = WindowFolds.Reporter()
        let flat = WindowFolds.Region(x: 415, y: 0, width: 20, height: 900, active: false)
        XCTAssertNil(reporter.hello(contractMinor: 6))
        XCTAssertNil(reporter.hello(contractMinor: nil))
        XCTAssertTrue(reporter.read([flat]).changed)
        XCTAssertNil(reporter.read([]).send)
    }

    func testANewEngineWaitsForItsOwnHello() {
        var reporter = WindowFolds.Reporter()
        let flat = WindowFolds.Region(x: 415, y: 0, width: 20, height: 900, active: false)
        XCTAssertNotNil(reporter.hello(contractMinor: 7))
        reporter.engineStopped()
        XCTAssertNil(reporter.read([flat]).send)
        XCTAssertEqual(folds(reporter.hello(contractMinor: 7) ?? [:]).count, 1)
    }
}
