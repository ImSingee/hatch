import Foundation
import XCTest

@testable import HatchAppCore

/// Opening an App's package from the cache: a cached package the trust store
/// refuses (its release key was revoked, say) is replaced by the live one
/// right away, once, instead of failing this open.
final class PackageLoadTests: XCTestCase {
    private struct Unreachable: Error {}

    private final class Calls: @unchecked Sendable {
        var downloads = 0
        var opened: [String] = []
        var discarded: [String] = []
    }

    private let cached = URL(fileURLWithPath: "/cache/4.nshpkg")
    private let live = URL(fileURLWithPath: "/cache/download.nshpkg")

    private func load(
        cached: URL?, refusing: Set<String>, calls: Calls, failing: Set<String> = []
    ) async throws -> (String, String?) {
        let result = try await PackageLoad.open(
            cached: cached,
            download: {
                calls.downloads += 1
                return (self.live, "deployment-live")
            },
            open: { file -> String in
                calls.opened.append(file.lastPathComponent)
                if failing.contains(file.lastPathComponent) { throw Unreachable() }
                if refusing.contains(file.lastPathComponent) { throw PackageRefused("revoked") }
                return file.lastPathComponent
            },
            discard: { calls.discarded.append($0.lastPathComponent) })
        return (result.package, result.downloaded)
    }

    func testARefusedCachedPackageIsReplacedByTheLiveOneOnce() async throws {
        let calls = Calls()
        let (package, downloaded) = try await load(cached: cached, refusing: ["4.nshpkg"], calls: calls)
        XCTAssertEqual(package, "download.nshpkg")
        XCTAssertEqual(downloaded, "deployment-live")
        XCTAssertEqual(calls.downloads, 1)
        XCTAssertEqual(calls.opened, ["4.nshpkg", "download.nshpkg"])
        XCTAssertEqual(calls.discarded, ["4.nshpkg"])
    }

    func testFailsWhenTheLivePackageIsRefusedToo() async {
        let calls = Calls()
        do {
            _ = try await load(cached: cached, refusing: ["4.nshpkg", "download.nshpkg"], calls: calls)
            XCTFail("opened a refused package")
        } catch {
            XCTAssertTrue(error is PackageRefused)
        }
        XCTAssertEqual(calls.downloads, 1)
        XCTAssertEqual(calls.discarded, ["4.nshpkg", "download.nshpkg"])
    }

    func testAFreshDownloadThatIsRefusedIsNotFetchedAgain() async {
        let calls = Calls()
        do {
            _ = try await load(cached: nil, refusing: ["download.nshpkg"], calls: calls)
            XCTFail("opened a refused package")
        } catch {
            XCTAssertTrue(error is PackageRefused)
        }
        XCTAssertEqual(calls.downloads, 1)
        XCTAssertEqual(calls.discarded, ["download.nshpkg"])
    }

    func testAnotherFailureKeepsTheCachedPackage() async {
        let calls = Calls()
        do {
            _ = try await load(cached: cached, refusing: [], calls: calls, failing: ["4.nshpkg"])
            XCTFail("opened without trust material")
        } catch {
            XCTAssertTrue(error is Unreachable)
        }
        XCTAssertEqual(calls.downloads, 0)
        XCTAssertEqual(calls.discarded, [])
    }

    func testACachedPackageTheStoreTakesNeedsNoDownload() async throws {
        let calls = Calls()
        let (package, downloaded) = try await load(cached: cached, refusing: [], calls: calls)
        XCTAssertEqual(package, "4.nshpkg")
        XCTAssertNil(downloaded)
        XCTAssertEqual(calls.downloads, 0)
        XCTAssertEqual(calls.discarded, [])
    }
}
