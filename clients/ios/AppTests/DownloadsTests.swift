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
                "/api/app/a1/hook/start": ("302 Found\r\nLocation: /api/app/a1/hook/beds.json", ""),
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
            (
                """
                const link = document.createElement('a');
                link.href = '/api/app/a1/hook/start'; link.download = ''; link.click()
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

    /// The App can leave its window as the system asks where its file goes:
    /// that picker is the user's, not one of the page's own.
    func testTheAppLeavingKeepsThePickerThatSavesItsFile() async throws {
        let path = "/app/notes/embed/"
        let instance = try await LoopbackInstance(answering: path, with: 200, body: "<p>Notes")
        defer { instance.close() }
        let downloads = Self.downloads()
        let runner = try WebAppRunnerTests().runner(
            on: instance, opening: path, scope: .app(target: path), downloads: downloads)
        defer { runner.stop() }
        try await runner.start()
        let web = try XCTUnwrap(runner.view as? WKWebView)
        try await web.evaluateJavaScript(
            """
            {
                const link = document.createElement('a');
                link.href = URL.createObjectURL(new Blob(['hello'])); link.download = 'made.txt'; link.click();
            }
            true
            """)
        try await waitUntil { picker != nil }
        let coming = try XCTUnwrap(picker)
        XCTAssertTrue(coming.isBeingPresented, "it is still on its way up")
        web.removeFromSuperview()
        try await waitUntil { !coming.isBeingPresented }
        // One taken away then is gone after its animation.
        try await Task.sleep(nanoseconds: 1_500_000_000)
        XCTAssertTrue(picker === coming)
        XCTAssertEqual(held(downloads), ["made.txt": "hello"])
    }

    /// WebKit starts no download before its check for fraudulent sites ends,
    /// which a busy or offline device can draw out for minutes. The view shows
    /// nothing but the instance, so it asks for no such check.
    func testNoFileWaitsForACheckOfTheInstance() async throws {
        let path = "/app/notes/embed/"
        let instance = try await LoopbackInstance(answering: path, with: 200, body: "<p>Notes")
        defer { instance.close() }
        for scope in [WebSurface.Scope.app(target: path), .pages] {
            let runner = try WebAppRunnerTests().runner(on: instance, opening: path, scope: scope)
            defer { runner.stop() }
            let web = try XCTUnwrap(runner.view as? WKWebView)
            XCTAssertFalse(web.configuration.preferences.isFraudulentWebsiteWarningEnabled)
        }
    }

    /// A backend may take long to answer with its file, which WebKit takes
    /// for a page until then: the user sees that it is on its way, and can
    /// give it up.
    func testAFileTheBackendIsSlowToAnswerShowsThatItIsOnItsWay() async throws {
        let path = "/app/notes/embed/"
        let (file, other) = ("/api/app/a1/app/export", "/api/app/a1/app/plan")
        let csv = "200 OK\r\nContent-Type: text/csv\r\nContent-Disposition: attachment; filename="
        let instance = try await LoopbackInstance(
            answering: path, with: 200, body: "<p>Notes",
            files: [file: ("\(csv)b.csv", "a,b"), other: ("\(csv)plan.csv", "c,d")])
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

        // One the page asks for instead takes its place, and still arrives.
        try await ask()
        instance.hold(other)
        try await web.evaluateJavaScript("location.href = '\(other)'; true")
        try await Task.sleep(nanoseconds: 1_500_000_000)
        XCTAssertEqual(alert?.title, HostText.downloading.text())
        instance.release()
        try await waitUntil { picker != nil }
        XCTAssertEqual(held(downloads), ["plan.csv": "c,d"])
        try await close(XCTUnwrap(picker))

        // The page gives the load up itself.
        try await ask()
        try await web.evaluateJavaScript("window.stop(); true")
        try await waitUntil { Self.root.presentedViewController == nil }
        XCTAssertNil(Self.root.presentedViewController)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: downloads.staging.path), [])
    }

    /// The page gives up its load before WebKit began it, as it can while the
    /// app is slow to allow it: WebKit says nothing more of such a load.
    func testAFileThePageGivesUpBeforeItsLoadBeganShowsNothing() async throws {
        let path = "/app/notes/embed/", file = "/api/app/a1/app/export"
        let instance = try await LoopbackInstance(answering: path, with: 200, body: "<p>Notes", files: [file: ("200 OK", "")])
        defer { instance.close() }
        let downloads = Self.downloads()
        let runner = try WebAppRunnerTests().runner(
            on: instance, opening: path, scope: .app(target: path), downloads: downloads)
        defer { runner.stop() }
        try await runner.start()
        let web = try XCTUnwrap(runner.view as? WKWebView)
        instance.hold(file)
        web.evaluateJavaScript(
            "location.href = '\(file)'; setTimeout(() => window.stop(), 100); true", completionHandler: nil)
        // The app stands still until the page has given up.
        Thread.sleep(forTimeInterval: 0.5)
        // Longer than a download runs before it shows.
        try await Task.sleep(nanoseconds: 1_500_000_000)
        XCTAssertNil(Self.root.presentedViewController)
        XCTAssertEqual((try? FileManager.default.contentsOfDirectory(atPath: downloads.staging.path)) ?? [], [])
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
            _ = downloads.fetch(URL(string: instance.origin + path)!, from: instance.origin, token: "token-1") {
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

    /// A download ends while the failure of another stands above the
    /// progress: the failure stays until it is read, then the file is saved.
    func testAFailureStandsWhileAnotherDownloadEnds() async throws {
        let (file, gone) = ("/api/agent/attachments/at_1", "/api/agent/attachments/at_2")
        let instance = try await LoopbackInstance(
            answering: "/", with: 200, body: "",
            files: [
                file: ("200 OK\r\nContent-Disposition: attachment; filename=a.txt", "hello"), gone: ("404 Not Found", ""),
            ])
        defer { instance.close() }
        let downloads = Self.downloads()
        instance.hold(file)
        for path in [file, gone] {
            XCTAssertTrue(downloads.fetch(URL(string: instance.origin + path)!, from: instance.origin, token: "token-1") {})
            try await waitUntil { alert != nil && !Self.top.isBeingPresented }
        }
        try await waitUntil { alert?.message == HostText.downloadRefused.text(404) }
        let failure = try XCTUnwrap(alert)
        instance.release()
        try await waitUntil { downloads.waiting == 1 }
        XCTAssertEqual(held(downloads), ["a.txt": "hello"])
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertIdentical(alert, failure)
        failure.dismiss(animated: false)
        try await waitUntil { picker != nil }
        XCTAssertNotNil(picker)
    }

    /// The last download fails while another file waits to be saved: UIKit
    /// makes the save picker ready for a moment before it shows, and the
    /// failure told meanwhile stands over it.
    func testAFailureIsToldWhileTheSavePickerIsOnItsWay() async throws {
        final class Page: DownloadPage { let isOnScreen = true }
        let file = "/api/agent/attachments/at_1"
        let instance = try await LoopbackInstance(
            answering: "/", with: 200, body: "",
            files: [file: ("200 OK\r\nContent-Disposition: attachment; filename=a.txt", "hello")])
        defer { instance.close() }
        let downloads = Self.downloads()
        let other = try XCTUnwrap(downloads.expect(from: instance.origin, for: Page()) {})
        XCTAssertTrue(downloads.fetch(URL(string: instance.origin + file)!, from: instance.origin, token: "token-1") {})
        // On disk is too early: the picker is due once the app heard of it.
        try await waitUntil { downloads.waiting == 1 }
        XCTAssertEqual(held(downloads), ["a.txt": "hello"])
        downloads.end(other, why: "No room")
        try await waitUntil { alert?.message == "No room" }
        let failure = try XCTUnwrap(alert)
        XCTAssertTrue(failure.presentingViewController is UIDocumentPickerViewController)
        failure.dismiss(animated: false)
        try await waitUntil { picker != nil }
        // The failure does not come up a second time.
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertNotNil(picker)
    }

    /// A failure is told, and a file comes before it is read: nothing shows
    /// over the failure, which would take that with it as the user answers.
    func testNothingShowsOverAFailureUntilItIsRead() async throws {
        final class Page: DownloadPage { let isOnScreen = true }
        let file = "/api/agent/attachments/at_1"
        let instance = try await LoopbackInstance(
            answering: "/", with: 200, body: "",
            files: [file: ("200 OK\r\nContent-Disposition: attachment; filename=a.txt", "hello")])
        defer { instance.close() }
        let downloads = Self.downloads()
        instance.hold(file)
        let other = try XCTUnwrap(downloads.expect(from: instance.origin, for: Page()) {})
        XCTAssertTrue(downloads.fetch(URL(string: instance.origin + file)!, from: instance.origin, token: "token-1") {})
        downloads.end(other, why: "No room")
        try await waitUntil { alert?.message == "No room" && !Self.top.isBeingPresented }
        let failure = try XCTUnwrap(alert)
        // Long enough that the download would show that it runs.
        try await Task.sleep(nanoseconds: 1_500_000_000)
        XCTAssertIdentical(Self.top, failure)
        instance.release()
        try await waitUntil { held(downloads) == ["a.txt": "hello"] }
        try await Task.sleep(nanoseconds: 1_500_000_000)
        XCTAssertIdentical(Self.top, failure)
        failure.dismiss(animated: false)
        try await waitUntil { picker != nil }
        XCTAssertNotNil(picker)
    }

    /// Each page's user hears once that no more start, and what a closed App
    /// left counts for nobody else.
    func testEachPageHasItsOwnRoom() async throws {
        final class Page: DownloadPage { let isOnScreen = true }
        let downloads = Self.downloads()
        let origin = "http://127.0.0.1:9"
        var pages = [Page(), Page()]
        for page in pages {
            for _ in 0..<20 { XCTAssertNotNil(downloads.expect(from: origin, for: page) {}) }
        }
        try await waitUntil { alert?.title == HostText.downloading.text() && !Self.top.isBeingPresented }
        for page in pages {
            for _ in 0..<2 { XCTAssertNil(downloads.expect(from: origin, for: page) {}) }
            try await waitUntil { alert?.message == HostText.downloadsFull.text() && !Self.top.isBeingPresented }
            alert?.dismiss(animated: false)
            try await waitUntil { alert?.title == HostText.downloading.text() }
        }
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertEqual(alert?.title, HostText.downloading.text())
        pages = []
        XCTAssertTrue(downloads.fetch(URL(string: origin)!, from: origin, token: "token-1") {})
        downloads.stopAll(from: origin)
    }

    /// No room for the file: the user hears why it did not come, and not that
    /// others are in its way.
    func testAFileWithNoPlaceToWaitInSaysWhy() async throws {
        let file = "/api/agent/attachments/at_1"
        let instance = try await LoopbackInstance(
            answering: "/", with: 200, body: "",
            files: [file: ("200 OK\r\nContent-Disposition: attachment; filename=a.txt", "hello")])
        defer { instance.close() }
        let downloads = Self.downloads()
        try Data().write(to: downloads.staging)
        XCTAssertTrue(downloads.fetch(URL(string: instance.origin + file)!, from: instance.origin, token: "token-1") {})
        try await waitUntil { alert?.title == HostText.couldNotDownloadNamed.text("a.txt") }
        XCTAssertEqual(alert?.title, HostText.couldNotDownloadNamed.text("a.txt"))
    }

    private static let page = "/app/notes/embed/"
    /// Saves a file the page makes. One at a time: of those a page asks for
    /// at one moment WebKit takes the last only, and on a slow machine a
    /// page's timers all come at one moment.
    private static func save(_ name: String) -> String {
        """
        { const link = document.createElement('a');
          link.href = URL.createObjectURL(new Blob(['x'])); link.download = '\(name)'; link.click(); } true
        """
    }

    /// What a page starts while the user does not see it waits until they
    /// do, or goes with the page.
    func testAHiddenAppsDownloadWaitsForTheUserToSeeIt() async throws {
        let instance = try await LoopbackInstance(answering: Self.page, with: 200, body: "<p>Notes")
        defer { instance.close() }
        for seen in [true, false] {
            let downloads = Self.downloads()
            let runner = try WebAppRunnerTests().runner(
                on: instance, opening: Self.page, scope: .app(target: Self.page), downloads: downloads)
            defer { runner.stop() }
            try await runner.start()
            let web = try XCTUnwrap(runner.view as? WKWebView)
            web.isHidden = true
            try await web.evaluateJavaScript(Self.save("0.txt"))
            try await waitUntil { downloads.waiting == 1 }
            XCTAssertEqual(held(downloads), ["0.txt": "x"])
            try await Task.sleep(nanoseconds: 1_200_000_000)
            XCTAssertNil(Self.root.presentedViewController)
            if !seen { runner.stop() }
            web.isHidden = false
            try await waitUntil { picker != nil || !seen }
            XCTAssertEqual(held(downloads), seen ? ["0.txt": "x"] : [:])
            if seen { try await close(XCTUnwrap(picker)) }
        }
        XCTAssertNil(Self.root.presentedViewController)
    }

    /// A page may not have more under way than fits, which is said once. The
    /// user who cancels gives up what else it has waiting, and WebKit's
    /// download goes with it.
    func testCancelingDropsThePagesOthersAndTooManyIsSaid() async throws {
        let export = "/api/app/a1/app/export"
        let instance = try await LoopbackInstance(
            answering: Self.page, with: 200, body: "<p>Notes",
            files: [export: ("200 OK\r\nContent-Type: text/csv", "a,b")])
        defer { instance.close() }
        let downloads = Self.downloads()
        let runner = try WebAppRunnerTests().runner(
            on: instance, opening: Self.page, scope: .app(target: Self.page), downloads: downloads)
        defer { runner.stop() }
        try await runner.start()
        let web = try XCTUnwrap(runner.view as? WKWebView)
        try await web.evaluateJavaScript(Self.save("0.txt"))
        try await waitUntil { picker != nil }
        let first = try XCTUnwrap(picker)
        for more in 1..<20 {
            try await web.evaluateJavaScript(Self.save("\(more).txt"))
            try await waitUntil { downloads.waiting == more }
            guard held(downloads).count == more + 1 else { return XCTFail("\(more).txt did not come") }
        }
        try await web.evaluateJavaScript(Self.save("20.txt"))
        try await waitUntil { alert?.message == HostText.downloadsFull.text() }
        let full = alert
        XCTAssertEqual(full?.message, HostText.downloadsFull.text())
        try await web.evaluateJavaScript(Self.save("21.txt"))
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertTrue(alert === full)
        XCTAssertEqual(held(downloads).count, 20)
        alert?.dismiss(animated: false)
        first.delegate?.documentPickerWasCancelled?(first)
        first.dismiss(animated: false)
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertNil(Self.root.presentedViewController)
        XCTAssertEqual(held(downloads), [:])

        instance.hold(export)
        try await web.evaluateJavaScript("{const a = document.createElement('a'); a.href = '\(export)'; a.download = ''; a.click()}; true")
        try await waitUntil { !downloads.kept.isEmpty }
        XCTAssertEqual(downloads.kept.count, 1)
        downloads.stopAll(from: instance.origin)
        XCTAssertTrue(downloads.kept.isEmpty)
        instance.release()
    }

    /// Two instances' files share one picker: leaving one asks again for the
    /// other's.
    func testLeavingAnInstanceKeepsTheFilesOfAnother() async throws {
        let file = "/api/agent/attachments/at_1"
        var instances: [LoopbackInstance] = []
        defer { for instance in instances { instance.close() } }
        let downloads = Self.downloads()
        for name in ["a.txt", "b.txt"] {
            let instance = try await LoopbackInstance(
                answering: "/", with: 200, body: "",
                files: [file: ("200 OK\r\nContent-Disposition: attachment; filename=\(name)", "hello")])
            instances.append(instance)
            instance.hold(file)
            _ = downloads.fetch(URL(string: instance.origin + file)!, from: instance.origin, token: "token-1") {}
        }
        for instance in instances {
            try await waitUntil { instance.asked == [file] }
            instance.release()
        }
        try await waitUntil { picker != nil }
        let both = try XCTUnwrap(picker)
        XCTAssertEqual(held(downloads).keys.sorted(), ["a.txt", "b.txt"])
        downloads.stopAll(from: instances[0].origin)
        try await waitUntil { picker != nil && picker !== both }
        XCTAssertEqual(held(downloads), ["b.txt": "hello"])
        try await close(XCTUnwrap(picker))
        XCTAssertEqual(held(downloads), [:])
    }

    /// Signing out takes away what waits to be saved.
    func testLeavingTheInstanceStopsItsDownloads() async throws {
        let file = "/api/agent/attachments/at_1"
        let instance = try await LoopbackInstance(
            answering: "/", with: 200, body: "", files: [file: ("200 OK\r\nContent-Type: text/plain", "hello")])
        defer { instance.close() }
        let downloads = Self.downloads()
        _ = downloads.fetch(URL(string: instance.origin + file)!, from: instance.origin, token: "token-1") {}
        try await waitUntil { picker != nil }
        downloads.stopAll(from: instance.origin)
        try await waitUntil { Self.root.presentedViewController == nil }
        XCTAssertNil(Self.root.presentedViewController)
        XCTAssertEqual(held(downloads), [:])
    }
}
