import XCTest

@testable import HatchShellCore

final class DeviceModelTests: XCTestCase {
    func testNamesTheModelAndNothingItDoesNotKnow() {
        XCTAssertEqual(DeviceModel.name("iPhone18,1"), "iPhone 17 Pro")
        // One name for the variants of a model.
        XCTAssertEqual(DeviceModel.name("iPad13,18"), DeviceModel.name("iPad13,19"))
        XCTAssertNil(DeviceModel.name("iPhone99,9"))
    }
}
