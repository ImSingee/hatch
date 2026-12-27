import HatchAppCore
import HatchShellCore
import NativeShell
import UniformTypeIdentifiers
import XCTest

@testable import Hatch

/// The system's pickers a native App opens, and the files it saves.
@MainActor
final class NativeDeviceTests: XCTestCase {
    override class func setUp() {
        super.setUp()
        MainActor.assumeIsolated { ScreenTimeService.awaitAnswer() }
    }

    private static var root: UIViewController {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first?.rootViewController }.first!
    }
    private var picker: UIDocumentPickerViewController? {
        Self.root.view.window?.topmost as? UIDocumentPickerViewController
    }
    private let engine = NshAppView()
    private let downloads = DownloadsTests.downloads()
    private lazy var device = NativeDevice(
        engine: engine, origin: "https://hatch.example", downloads: downloads, unauthorized: {})
    private let directory = FileManager.default.temporaryDirectory.appendingPathComponent("device-\(UUID().uuidString)")

    override func setUp() async throws {
        Self.root.view.addSubview(engine)
        device.arrival = patience
        device.start = patience
    }
    override func tearDown() async throws {
        engine.removeFromSuperview()
        try? FileManager.default.removeItem(at: directory)
        Self.root.dismiss(animated: false)
        try await waitUntil { Self.root.presentedViewController == nil }
    }

    /// What the system hands over: a copy in a place of its own.
    private func file(_ name: String, _ text: String) throws -> URL {
        let place = directory.appendingPathComponent("system-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
        try Data(text.utf8).write(to: place.appendingPathComponent(name))
        return place.appendingPathComponent(name)
    }

    private func close(_ picker: UIDocumentPickerViewController) async throws {
        picker.dismiss(animated: false)
        try await waitUntil { Self.root.presentedViewController == nil }
    }

    func testAnAppPicksOneTimeAfterAnotherAndNothingStaysUpWithoutIt() async throws {
        let any = DevicePick(photos: false, types: [], multiple: true)
        let first = Task { try await device.pick(any, into: directory) }
        try await waitUntil { picker != nil }
        do {
            _ = try await device.pick(any, into: directory)
            XCTFail("a second picker came up")
        } catch Unpicked.busy {}
        let up = try XCTUnwrap(picker)
        up.delegate?.documentPicker?(up, didPickDocumentsAt: [try file("a.csv", "1"), try file("a.csv", "22")])
        let files = try await first.value
        XCTAssertEqual(files.map(\.url.lastPathComponent), ["a.csv", "a.csv"])
        XCTAssertEqual(files.map(\.type), ["text/csv", "text/csv"])
        XCTAssertEqual(try files.map { try String(contentsOf: $0.url, encoding: .utf8) }, ["1", "22"])

        // At once, while the last one still goes away.
        up.dismiss(animated: true)
        let second = Task { try await device.pick(any, into: directory) }
        try await waitUntil { picker != nil && picker !== up }
        device.endPick()
        let none = try await second.value
        XCTAssertEqual(none.count, 0)
        try await waitUntil { Self.root.presentedViewController == nil }
        XCTAssertNil(Self.root.presentedViewController)
        do {
            _ = try await device.pick(any, into: directory)
            XCTFail("an App that ended picks")
        } catch Unpicked.busy {}
    }

    /// A long video still comes in from the library after its picker went.
    func testWhatTheUserPickedMayComeLongAfterThePickerWent() async throws {
        let any = DevicePick(photos: false, types: [], multiple: true)
        device.start = 15
        let late = Date().addingTimeInterval(device.start)
        let picked = Task { try await device.pick(any, into: directory) }
        try await waitUntil { picker?.isBeingPresented == false }
        if Date() > late { throw XCTSkip("the picker took too long to come up to tell") }
        let up = try XCTUnwrap(picker)
        try await close(up)
        try await waitUntil { Date() > late.addingTimeInterval(1) }
        up.delegate?.documentPicker?(up, didPickDocumentsAt: [try file("a.csv", "1")])
        let files = try await picked.value
        XCTAssertEqual(files.map(\.url.lastPathComponent), ["a.csv"])
    }

    func testAnAppHearsWhetherTheUserSavedItsFile() async throws {
        func save(_ text: String) throws -> (outgoing: any OutgoingFile, saved: Task<Bool, Never>) {
            let outgoing = try XCTUnwrap(device.beginSave(stop: {}))
            let file = outgoing.directory.appendingPathComponent("a.txt")
            try Data(text.utf8).write(to: file)
            return (outgoing, Task { await device.save(outgoing, file) })
        }
        for keeps in [true, false] {
            let (outgoing, saved) = try save("a")
            try await waitUntil { picker != nil }
            // The user is asked: the App takes it back no more.
            device.endSave(outgoing)
            let up = try XCTUnwrap(picker)
            XCTAssertTrue(FileManager.default.fileExists(atPath: outgoing.directory.path))
            if keeps {
                up.delegate?.documentPicker?(up, didPickDocumentsAt: [directory])
            } else {
                up.delegate?.documentPickerWasCancelled?(up)
            }
            let answer = await saved.value
            XCTAssertEqual(answer, keeps)
            try await close(up)
            XCTAssertFalse(FileManager.default.fileExists(atPath: outgoing.directory.path))
        }
        // One that waits while the App is not on screen goes with it.
        engine.isHidden = true
        let (outgoing, saved) = try save("a")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertNil(picker)
        device.endSave(outgoing)
        let answer = await saved.value
        XCTAssertFalse(answer)
        XCTAssertFalse(FileManager.default.fileExists(atPath: outgoing.directory.path))
    }

    /// Whether the user is asked where a file of the App goes, whose fetch
    /// ends after `meanwhile`.
    private func save(_ meanwhile: () -> Void = {}) throws -> (outgoing: any OutgoingFile, saved: Task<Bool, Never>) {
        let outgoing = try XCTUnwrap(device.beginSave(stop: {}))
        meanwhile()
        let file = outgoing.directory.appendingPathComponent("a.txt")
        try Data("a".utf8).write(to: file)
        return (outgoing, Task { await device.save(outgoing, file) })
    }

    /// The user may have turned to another App while the file came.
    func testNobodyIsAskedWhereAFileGoesOverAnotherApp() async throws {
        let (_, saved) = try save { engine.isHidden = true }
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertEqual(downloads.waiting, 1)
        XCTAssertNil(picker)
        engine.isHidden = false
        try await waitUntil { picker != nil }
        let up = try XCTUnwrap(picker)
        up.delegate?.documentPickerWasCancelled?(up)
        let answer = await saved.value
        XCTAssertFalse(answer)
        try await close(up)
    }

    /// A picker waits for an alert to be answered: the App may take its file
    /// back until then, or leave the screen.
    func testAPickerThatWaitsToShowIsNotUpYet() async throws {
        for leaves in [false, true] {
            let alert = UIAlertController(title: "a", message: nil, preferredStyle: .alert)
            Self.root.present(alert, animated: false)
            try await waitUntil { alert.viewIfLoaded?.window != nil && !alert.isBeingPresented }
            let (outgoing, saved) = try save()
            var answer: Bool?
            Task { answer = await saved.value }
            try await Task.sleep(nanoseconds: 300_000_000)
            if leaves { engine.isHidden = true } else { device.endSave(outgoing) }
            alert.dismiss(animated: false)
            try await Task.sleep(nanoseconds: 1_000_000_000)
            XCTAssertNil(picker)
            if leaves { device.endSave(outgoing) }
            try await waitUntil { answer != nil }
            XCTAssertEqual(answer, false)
        }
    }

    /// A photo may come in after its App closed and its files were deleted.
    func testNothingComesBackWhereAPickWasDeleted() throws {
        let late = try file("a.jpg", "1")
        let gone = directory.appendingPathComponent("gone")
        XCTAssertThrowsError(try NativeDevice.take(late, 0, gone))
        XCTAssertFalse(FileManager.default.fileExists(atPath: gone.path))
    }

    func testAnAppSharesWithoutWaitingForTheUser() async throws {
        let place = try device.beginShare()
        let file = place.appendingPathComponent("a b.csv")
        try Data("a,b".utf8).write(to: file)
        for share in [DeviceShare.file(file), .words(text: "Beds", url: URL(string: "https://example.com/"))] {
            try await device.share(share, wanted: { true })
            let sheet = try XCTUnwrap(Self.root.presentedViewController as? UIActivityViewController)
            // An iPad shows it at a place in the App, and none without one.
            if UIDevice.current.userInterfaceIdiom == .pad {
                XCTAssertEqual(try XCTUnwrap(sheet.popoverPresentationController).sourceView, engine)
            }
            device.arrival = 0.5
            do {
                try await device.share(share, wanted: { true })
                XCTFail("a second share sheet came up")
            } catch Unpicked.busy {}
            device.arrival = patience
            sheet.dismiss(animated: false)
            try await waitUntil { Self.root.presentedViewController == nil }
        }
        try await device.share(.words(text: "a", url: nil), wanted: { true })
        device.endPick()
        try await waitUntil { Self.root.presentedViewController == nil }
        // Who got the file may still read it.
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
        try FileManager.default.removeItem(at: place)
    }

    func testAFileToShareStaysAWhileFromWhenTheSheetHasIt() async throws {
        device.sharedFor = 1
        let place = try device.beginShare()
        let file = place.appendingPathComponent("a.csv")
        try Data("a,b".utf8).write(to: file)
        // A large one takes its time to get here.
        try await Task.sleep(nanoseconds: 2_000_000_000)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
        do {
            try await device.share(.file(file), wanted: { false })
            XCTFail("a share sheet came up that nobody wants")
        } catch is CancellationError {}
        XCTAssertNil(Self.root.presentedViewController)
        try await device.share(.file(file), wanted: { true })
        try await waitUntil { !FileManager.default.fileExists(atPath: place.path) }
        XCTAssertFalse(FileManager.default.fileExists(atPath: place.path))
    }

    func testWhatIsSharedGoesWithItsOwnInstanceOnly() throws {
        let other = NativeDevice(
            engine: engine, origin: "https://other.example", downloads: downloads, unauthorized: {})
        let (mine, theirs) = (try device.beginShare(), try other.beginShare())
        NativeDevice.dropShared("https://hatch.example")
        XCTAssertFalse(FileManager.default.fileExists(atPath: mine.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: theirs.path))
        // The user may sign in again.
        XCTAssertTrue(FileManager.default.fileExists(atPath: try device.beginShare().path))
        for origin in ["https://hatch.example", "https://other.example"] { NativeDevice.dropShared(origin) }
        XCTAssertFalse(FileManager.default.fileExists(atPath: theirs.path))
    }

    func testTheSystemsNamesForWhatAnAppTakes() throws {
        XCTAssertEqual(PickedTypes.types([]), [.data])
        XCTAssertEqual(PickedTypes.types(["image/*", ".csv", "application/pdf"]), [.image, .commaSeparatedText, .pdf])
        // The files of a type nobody registered are under no type of their own.
        for types in [["application/x-of-its-own"], ["text/csv", "application/yaml"], ["image/*", "of-its-own/*"]] {
            XCTAssertEqual(PickedTypes.types(types), [.data])
        }
        // An ending nobody registered still shows its files.
        XCTAssertEqual(PickedTypes.types([".hatchx"]).first?.preferredFilenameExtension, "hatchx")
        XCTAssertEqual(PickedTypes.representation(["public.heic", "public.jpeg"]), "public.jpeg")
        XCTAssertEqual(PickedTypes.representation(["com.apple.live-photo-bundle", "public.heic"]), "public.heic")
        XCTAssertEqual(PickedTypes.representation(["com.apple.quicktime-movie"]), "com.apple.quicktime-movie")
        XCTAssertNil(PickedTypes.representation(["public.plain-text"]))
    }
}
