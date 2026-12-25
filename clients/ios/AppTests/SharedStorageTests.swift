import NativeShell
import UIKit
import XCTest

@testable import Hatch
@testable import HatchAppCore

/// A glance tap runs its App in an engine of its own on the App's storage
/// directory, also while the App is open. That is safe because NSH gives the
/// engines of one process that name the same directory one set of entries.
@MainActor
final class SharedStorageTests: XCTestCase {
    /// An App the user opens while its background task runs starts once the
    /// task's engine was released (`BackgroundTaskCenter.userOpens`): from
    /// then on that engine must write nothing.
    func testAReleasedEngineWritesNothingMore() async throws {
        let (package, setup) = try await probe()
        var task: Probe? = try await Probe(package(), setup, ["count": "count"])
        func count(_ probe: Probe?) -> Int { Int(probe?.entries?["count"] ?? "") ?? 0 }
        let open = try await Probe(package(), setup, [:])
        try await waitUntil { count(open) > 5 }
        XCTAssertGreaterThan(count(open), 5, "it hears of what the task's engine writes")
        task = nil
        XCTAssertNil(task)
        // What was written before may still be on its way to the other engine.
        try await Task.sleep(nanoseconds: 300_000_000)
        let last = count(open)
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertEqual(count(open), last)
    }

    /// Opens the signed probe, anew for each engine (an opened package runs
    /// once), and what its engines run with.
    private func probe() async throws -> (() async throws -> NshPackage, EngineSetup) {
        let bundle = Bundle(for: Self.self)
        let file = try XCTUnwrap(bundle.url(forResource: "storage-probe", withExtension: "nshpkg", subdirectory: "TestFixtures"))
        let root = try XCTUnwrap(bundle.url(forResource: "root", withExtension: "pub", subdirectory: "TestFixtures"))
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let store = try NshStore(directory: directory.appendingPathComponent("trust"))
        try store.addRoot(String(contentsOf: root, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines))
        func package() async throws -> NshPackage {
            let opened = try await store.openPackage(at: file)
            return try XCTUnwrap(opened.handle as? NshPackage)
        }
        let setup = EngineSetup(
            platform: "ios", route: "", packageBuild: 1, appId: "storage-probe", accountDirectory: directory,
            cacheRoot: directory)
        return (package, setup)
    }

    func testATapAndTheOpenAppLoseNoneOfEachOthersEntries() async throws {
        let (package, setup) = try await probe()
        let both = ["open": "saved", "tap": "saved"]

        var open: Probe? = try await Probe(package(), setup, ["save": "open"])
        try await waitUntil { open?.entries == ["open": "saved"] }
        XCTAssertEqual(open?.entries, ["open": "saved"])

        var tap: Probe? = try await Probe(package(), setup, ["save": "tap"])
        try await waitUntil { tap?.entries == both && open?.entries == both }
        XCTAssertEqual(tap?.entries, both, "the tap reads what the open App saved")
        XCTAssertEqual(open?.entries, both, "the open App hears of what the tap saved")
        tap = nil

        // The App closes last, and writes what it holds.
        open = nil
        let saved = setup.storageDirectory.appendingPathComponent("storage.json")
        let onDisk = { (try? Data(contentsOf: saved)).flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } }
        try await waitUntil { onDisk() == both }
        XCTAssertEqual(onDisk(), both)
    }

    /// An engine with no window, started as `HeadlessApps` starts one.
    @MainActor
    private final class Probe {
        private let view = NshAppView(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        /// What the App last saw in its storage.
        private(set) var entries: [String: String]?

        init(_ package: NshPackage, _ setup: EngineSetup, _ params: [String: AnyHashable]) throws {
            try view.apply(setup)
            view.params = setup.params.merging(params) { $1 }
            view.onError = { XCTFail($0) }
            view.handle("hatch.nav.setTitle") { [weak self] data in
                let title = (data as? [String: Any])?["title"] as? String
                self?.entries = title.flatMap { try? JSONDecoder().decode([String: String].self, from: Data($0.utf8)) }
                return ["ok": true]
            }
            view.run(package)
            view.setNeedsLayout()
            view.layoutIfNeeded()
        }
    }
}
