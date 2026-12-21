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
        XCTAssertTrue(folds(WindowFolds.Reported().payload).isEmpty)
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
        var reported = WindowFolds.Reported()
        let flat = WindowFolds.Region(x: 415, y: 0, width: 20, height: 900, active: false)
        XCTAssertTrue(reported.update([]))
        XCTAssertFalse(reported.update([]))
        XCTAssertTrue(reported.update([flat]))
        XCTAssertFalse(reported.update([flat]))
        var bent = flat
        bent.active = true
        XCTAssertTrue(reported.update([bent]))
        XCTAssertEqual(folds(reported.payload).first?["state"] as? String, "halfOpened")
        XCTAssertTrue(reported.update([]))
    }
}
