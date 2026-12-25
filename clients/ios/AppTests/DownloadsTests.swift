import HatchShellCore
import WebKit
import XCTest

@testable import Hatch

/// What the user downloads, from a page in the real web view and from the
/// instance: the file the system's picker is given, and what is left after.
@MainActor
final class DownloadsTests: XCTestCase {
    override class func setUp() {
        super.setUp()
        MainActor.assumeIsolated { ScreenTimeService.awaitAnswer() }
    }

    static func downloads() -> Downloads {
        Downloads(
            staging: FileManager.default.temporaryDirectory.appendingPathComponent("downloads-\(UUID().uuidString)"),
            screen: { top })
    }

    private static var root: UIViewController {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first?.rootViewController }.first!
    }
    private static var top: UIViewController {
        var top = root
        while let presented = top.presentedViewController { top = presented }
        return top
    }
    private var picker: UIDocumentPickerViewController? { Self.top as? UIDocumentPickerViewController }
    private var alert: UIAlertController? { Self.top as? UIAlertController }

    override func tearDown() async throws {
        Self.root.dismiss(animated: false)
        try await waitUntil { Self.root.presentedViewController == nil }
    }

    /// The files waiting to be saved: name and text.
    private func held(_ downloads: Downloads) -> [String: String] {
        let files = FileManager.default.enumerator(at: downloads.staging, includingPropertiesForKeys: nil)?
            .compactMap { $0 as? URL }.filter { !$0.hasDirectoryPath } ?? []
        return Dictionary(uniqueKeysWithValues: files.map { ($0.lastPathComponent, (try? String(contentsOf: $0, encoding: .utf8)) ?? "") })
    }

    /// Hands the picker's end on, as the system does.
    private func close(_ picker: UIDocumentPickerViewController) async throws {
        picker.delegate?.documentPickerWasCancelled?(picker)
        picker.dismiss(animated: false)
        try await waitUntil { Self.root.presentedViewController == nil }
    }

    /// The file a page makes and the one its backend answers, each under its
    /// own name; the page stays where it is, and nothing is left here once
    /// the picker closed.
    func testAPageSavesWhatItMadeAndWhatItsBackendAnswers() async throws {
        let path = "/app/notes/embed/"
        let instance = try await LoopbackInstance(
            answering: path, with: 200, body: "<p>Notes",
            files: [
                "/api/app/a1/app/export": (
                    "200 OK\r\nContent-Type: text/csv\r\nContent-Disposition: attachment; filename=\"../b.csv\"", "a,b"
                ),
                "/api/app/a1/hook/beds.json": ("200 OK\r\nContent-Type: application/json", "[]"),
            ])
        defer { instance.close() }
        let downloads = Self.downloads()
        let runner = try WebAppRunnerTests().runner(
            on: instance, opening: path, scope: .app(target: path), downloads: downloads)
        defer { runner.stop() }
        try await runner.start()
        let web = try XCTUnwrap(runner.view as? WKWebView)
        for (script, saved) in [
            (
                """
                const url = URL.createObjectURL(new Blob(['hello'])), link = document.createElement('a');
                link.href = url; link.download = 'made.txt'; link.click(); URL.revokeObjectURL(url)
                """, ["made.txt": "hello"]
            ), ("location.href = '/api/app/a1/app/export'", ["b.csv": "a,b"]),
            (
                """
                const link = document.createElement('a');
                link.href = '/api/app/a1/hook/beds.json'; link.download = ''; link.click()
                """, ["beds.json": "[]"]
            ),
        ] {
            try await web.evaluateJavaScript("{\(script)}; true")
            try await waitUntil { picker != nil }
            // What WebKit makes of the `../` differs between its versions.
            let files = held(downloads)
            XCTAssertEqual(Dictionary(uniqueKeysWithValues: files.map { ($0.replacing(/^_/, with: ""), $1) }), saved)
            XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: downloads.staging.path).count, 1)
            XCTAssertEqual(web.url?.path, "/app/notes/embed")
            try await close(XCTUnwrap(picker))
            XCTAssertEqual(held(downloads), [:])
        }
    }

    /// A backend may take long to answer with its file, which WebKit takes
    /// for a page until then: the user sees that it is on its way, and can
    /// give it up.
    func testAFileTheBackendIsSlowToAnswerShowsThatItIsOnItsWay() async throws {
        let path = "/app/notes/embed/"
        let file = "/api/app/a1/app/export"
        let instance = try await LoopbackInstance(
            answering: path, with: 200, body: "<p>Notes",
            files: [file: ("200 OK\r\nContent-Type: text/csv\r\nContent-Disposition: attachment; filename=\"b.csv\"", "a,b")])
        defer { instance.close() }
        let downloads = Self.downloads()
        let runner = try WebAppRunnerTests().runner(
            on: instance, opening: path, scope: .app(target: path), downloads: downloads)
        defer { runner.stop() }
        try await runner.start()
        let web = try XCTUnwrap(runner.view as? WKWebView)
        func ask() async throws {
            instance.hold(file)
            try await web.evaluateJavaScript("location.href = '\(file)'; true")
            try await waitUntil { alert != nil }
            XCTAssertEqual(alert?.title, HostText.downloading.text())
        }

        try await ask()
        instance.release()
        try await waitUntil { picker != nil }
        XCTAssertEqual(held(downloads), ["b.csv": "a,b"])
        XCTAssertEqual(web.url?.path, "/app/notes/embed")
        try await close(XCTUnwrap(picker))

        try await ask()
        downloads.stopAll(from: instance.origin)
        try await waitUntil { Self.root.presentedViewController == nil }
        XCTAssertNil(Self.root.presentedViewController)
        XCTAssertFalse(web.isLoading)
        instance.release()
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertNil(Self.root.presentedViewController)
        XCTAssertEqual(held(downloads), [:])
        XCTAssertEqual(web.url?.path, "/app/notes/embed")
    }

    /// The session goes to the instance's file and to no other address, and
    /// what the instance refuses is said.
    func testAFileOfTheInstanceIsFetchedWithTheSessionAndNeverSentOn() async throws {
        let file = "/api/agent/attachments/at_1"
        let gone = "/api/agent/attachments/at_2"
        let instance = try await LoopbackInstance(
            answering: "/", with: 200, body: "",
            files: [
                file: ("200 OK\r\nContent-Disposition: attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.txt", "hello"),
                gone: ("302 Found\r\nLocation: /elsewhere", ""),
            ])
        defer { instance.close() }
        let downloads = Self.downloads()
        func fetch(_ path: String) {
            downloads.fetch(URL(string: instance.origin + path)!, from: instance.origin, token: "token-1") {
                XCTFail("the session still works")
            }
        }
        fetch(file)
        try await waitUntil { picker != nil }
        XCTAssertEqual(held(downloads), ["报告.txt": "hello"])
        XCTAssertTrue(try XCTUnwrap(instance.requests.first).contains("Authorization: Bearer token-1"))
        try await close(XCTUnwrap(picker))

        fetch(gone)
        try await waitUntil { alert != nil }
        XCTAssertEqual(alert?.message, HostText.downloadRefused.text(302))
        XCTAssertEqual(instance.asked, [file, gone])
        XCTAssertEqual(held(downloads), [:])
    }

    /// Signing out takes away what waits to be saved.
    func testLeavingTheInstanceStopsItsDownloads() async throws {
        let file = "/api/agent/attachments/at_1"
        let instance = try await LoopbackInstance(
            answering: "/", with: 200, body: "", files: [file: ("200 OK\r\nContent-Type: text/plain", "hello")])
        defer { instance.close() }
        let downloads = Self.downloads()
        downloads.fetch(URL(string: instance.origin + file)!, from: instance.origin, token: "token-1") {}
        try await waitUntil { picker != nil }
        downloads.stopAll(from: instance.origin)
        try await waitUntil { Self.root.presentedViewController == nil }
        XCTAssertNil(Self.root.presentedViewController)
        XCTAssertEqual(held(downloads), [:])
    }
}
