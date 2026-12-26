import XCTest

@testable import HatchShellCore

@MainActor
final class HeadlessPackagesTests: XCTestCase {
    func testARevokedPackageEndsAndNeverStarts() async {
        let packages = HeadlessPackages()
        let bad = RunningPackage(appId: "a1", build: 1, sha256: "s1")
        let good = RunningPackage(appId: "a2", build: 1, sha256: "s2")
        var ended: [String] = []
        _ = packages.add(bad) { ended.append("bad") }
        _ = packages.add(good) { ended.append("good") }
        let gone = packages.add(bad) { ended.append("released before") }
        packages.remove(gone)
        let before = packages.revocations
        let early = await packages.isRevoked(bad, since: before)
        XCTAssertFalse(early)

        await packages.endRevoked { $0 == bad }
        XCTAssertEqual(ended, ["bad"])
        // One that opened before the revocation and has not started yet.
        let late = await packages.isRevoked(bad, since: before)
        let other = await packages.isRevoked(good, since: before)
        XCTAssertTrue(late)
        XCTAssertFalse(other)
        // Opened after it: the trust store has refused it already.
        let after = await packages.isRevoked(bad, since: packages.revocations)
        XCTAssertFalse(after)
    }
}
