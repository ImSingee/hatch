import HatchShellCore
import Network
import WebKit
import XCTest

@testable import Hatch

/// The view of a web App or of an instance page, in the real web view
/// against an instance on loopback: what the UI is told when its first page
/// does not come, and where an App the page goes to opens.
@MainActor
final class WebAppRunnerTests: XCTestCase {
    private static let page = "/api/app/a1/web/"

    override class func setUp() {
        super.setUp()
        MainActor.assumeIsolated { ScreenTimeService.awaitAnswer() }
    }

    /// Only a page of the instance can be one it does not have; an App
    /// without its page is still there.
    func testAMissingPageIsNotAMissingApp() async throws {
        let app = try await code(opening: Self.page, scope: { .app(target: $0) }, status: 404)
        XCTAssertEqual(app, AppOpenFailure.packageUnavailable)
        let gone = try await code(opening: "/settings/gone", scope: { _ in .pages }, status: 404)
        XCTAssertEqual(gone, AppOpenFailure.notFound)
        let down = try await code(opening: "/settings", scope: { _ in .pages }, status: 503)
        XCTAssertEqual(down, AppOpenFailure.packageUnavailable)
    }

    /// A proxy in front of the instance sends the App's page to its sign-in.
    func testAPageLedElsewhereIsRefused() async throws {
        for elsewhere in ["/settings", "http://sign-in.example.test/"] {
            let led = try await code(opening: Self.page, scope: { .app(target: $0) }, status: 303, body: elsewhere)
            XCTAssertEqual(led, AppOpenFailure.pageRefused, elsewhere)
        }
    }

    /// The web's router changes the address without a load, as Open App on an
    /// App's Manage page does.
    func testAnAppThePagesRouterGoesToOpensAsALink() async throws {
        let path = "/app/notes/manage"
        let script = "<script>setTimeout(() => history.pushState(null, '', '/app/notes'), 500)</script>"
        let instance = try await LoopbackInstance(answering: path, with: 200, body: "<p>Manage\(script)")
        defer { instance.close() }
        var links: [String] = []
        let runner = try runner(on: instance, opening: path, scope: .pages, openLink: { links.append($0.absoluteString) })
        defer { runner.stop() }
        try await runner.start()
        let web = try XCTUnwrap(runner.view as? WKWebView)
        try await waitUntil { !links.isEmpty && web.url?.path == path }
        XCTAssertEqual(links, ["hatch:app/notes"])
        XCTAssertEqual(web.url?.path, path)
    }

    /// WebKit names a page as the view's address before it is there, and a
    /// redirect's target before it asks whether to go: only the decision
    /// answers for those. An App's screen opens once, and the page behind it
    /// stays, the first one too.
    func testAPageSentToAnAppOpensItOnceAndStays() async throws {
        let first = "/settings"
        let instance = try await LoopbackInstance(answering: first, with: 200, body: "<a href=/hop>Open</a>")
        defer { instance.close() }
        var told: [String] = []
        let runner = try runner(
            on: instance, opening: first, scope: .pages, end: { told.append("ended \($0)") },
            openLink: { told.append($0.absoluteString) })
        defer { runner.stop() }
        try await runner.start()
        let web = try XCTUnwrap(runner.view as? WKWebView)
        for page in [first, "/settings/users"] {
            if page != first {
                try await web.evaluateJavaScript("history.pushState(null, '', '\(page)'); true")
            }
            for leave in ["location.href = '/hop'", "document.querySelector('a').click()", "location.href = '/app/notes'"] {
                told = []
                try await web.evaluateJavaScript("\(leave); true")
                try await waitUntil { !told.isEmpty }
                // As long again as a second report would take.
                try await Task.sleep(nanoseconds: 500_000_000)
                XCTAssertEqual(told, ["hatch:app/notes"], "\(leave) from \(page)")
                XCTAssertEqual(web.url?.path, page, leave)
            }
        }
    }

    /// An App the user left keeps running: no link its script clicks takes
    /// them out of what they do, until they see it again.
    func testAnAppOffScreenTakesTheUserNowhere() async throws {
        let instance = try await LoopbackInstance(answering: Self.page, with: 200, body: "<p>Notes")
        defer { instance.close() }
        var left: [String] = []
        let runner = try runner(
            on: instance, opening: Self.page, scope: .app(target: Self.page),
            openOutside: { left.append($0.absoluteString) }, openLink: { left.append($0.absoluteString) })
        defer { runner.stop() }
        try await runner.start()
        let web = try XCTUnwrap(runner.view as? WKWebView)
        let window = try XCTUnwrap(web.window)
        let surface = UIView(frame: window.bounds)
        window.addSubview(surface)
        defer { surface.removeFromSuperview() }
        surface.addSubview(web)
        func click(_ to: String) async throws {
            try await web.evaluateJavaScript(
                "{ const a = document.createElement('a'); a.href = '\(to)'; document.body.append(a); a.click() } true")
        }
        let links = ["hatch:agent", "/settings", "https://elsewhere.example/a"]
        surface.isHidden = true
        for link in links { try await click(link) }
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertEqual(left, [])

        surface.isHidden = false
        for link in links {
            let before = left.count
            try await click(link)
            try await waitUntil { left.count > before }
        }
        XCTAssertEqual(left, ["hatch:agent", "hatch:/settings", "https://elsewhere.example/a"])
        XCTAssertEqual(web.url?.path, Self.page.hasSuffix("/") ? String(Self.page.dropLast()) : Self.page)
    }

    /// A swipe from the edge goes back through the App's own pages, and never
    /// to the sign-in's.
    func testGoesBackThroughTheAppsPagesOnly() async throws {
        let instance = try await LoopbackInstance(answering: Self.page, with: 200, body: "<p>Notes")
        defer { instance.close() }
        let runner = try runner(on: instance, opening: Self.page, scope: .app(target: Self.page))
        defer { runner.stop() }
        try await runner.start()
        let web = try XCTUnwrap(runner.view as? WKWebView)
        XCTAssertTrue(web.allowsBackForwardNavigationGestures)
        XCTAssertFalse(web.canGoBack)
        try await web.evaluateJavaScript("history.pushState(null, '', '#two'); true")
        try await waitUntil { web.canGoBack }
        XCTAssertEqual(web.backForwardList.backList.map(\.url.absoluteString), [instance.origin + Self.page])
    }

    /// A page that does not come in time ends the open.
    func testAnOpenEndsAtItsLimit() async throws {
        let instance = try await LoopbackInstance(answering: Self.page, with: 200, body: "<p>Late")
        defer { instance.close() }
        let runner = try runner(on: instance, opening: Self.page, scope: .app(target: Self.page), startLimit: 0)
        defer { runner.stop() }
        do {
            try await runner.start()
            XCTFail("The page came before the limit.")
        } catch let failure as AppOpenFailure {
            XCTAssertEqual(failure, AppOpenFailure(AppOpenFailure.packageUnavailable, "The App's page did not load in time."))
        }
    }

    /// The platform UI hides an App's surface when the user goes elsewhere:
    /// by a link or a notification also while a file picker is up. The page
    /// is told, and its next picker opens.
    func testAFilePickerGoesWithTheAppAndTheNextOneOpens() async throws {
        try await withPickingApp { app in
            try await app.pick()
            try await waitUntil { app.picks }
            XCTAssertTrue(app.picks)
            app.surface.isHidden = true
            try await waitUntil { !app.picks }
            XCTAssertFalse(app.picks)
            let cancelled = try await app.web.evaluateJavaScript("cancelled") as? Int
            XCTAssertEqual(cancelled, 1)

            app.surface.isHidden = false
            try await app.pick()
            try await waitUntil { app.picks }
            XCTAssertTrue(app.picks)
        }
    }

    /// The App leaves at the moment the picker comes up, and the runner sees
    /// it in the same turn, as when the app stood still for a while: UIKit
    /// then mostly drops WebKit's dismissal, not always.
    func testAFilePickerStillComingUpGoesWithTheApp() async throws {
        try await withPickingApp { app in
            for _ in 1...5 {
                let told = app.web.title
                app.web.evaluateJavaScript("input.click()", completionHandler: nil)
                let leaves = Task.detached {
                    try await Task.sleep(nanoseconds: 200_000_000)
                    await MainActor.run { app.surface.isHidden = true }
                }
                // The page's call, the App leaving and the runner's look at
                // it wait for the app together.
                Thread.sleep(forTimeInterval: 0.8)
                try await leaves.value
                // The page mostly hears that nothing was picked. Not where the
                // App was gone before the picker began to come up at all.
                let end = Date().addingTimeInterval(10)
                try await waitUntil { app.web.title != told || Date() > end }
                try await waitUntil { !app.picks }
                XCTAssertFalse(app.picks)
                app.surface.isHidden = false
                // The runner sees the App back.
                try await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
    }

    /// One the page asked for as the App left can come up when the user is
    /// elsewhere already: here it asks once the runner has seen the App gone.
    func testAFilePickerThatComesAfterTheAppLeftGoesToo() async throws {
        try await withPickingApp { app in
            app.surface.isHidden = true
            try await Task.sleep(nanoseconds: 1_000_000_000)
            try await app.pick()
            // Up only for a moment: the page says that it was.
            try await waitUntil { app.web.title == "1" && !app.picks }
            XCTAssertEqual(app.web.title, "1")
            XCTAssertFalse(app.picks)
        }
    }

    /// The same as the App's surface goes, or the App ends.
    func testAFilePickerStillComingUpGoesWithTheAppsSurface() async throws {
        try await withPickingApp { app in
            for _ in 1...3 {
                try await app.pickUntilItComesUp()
                app.surface.removeFromSuperview()
                try await waitUntil { !app.picks }
                XCTAssertFalse(app.picks)
                app.window.addSubview(app.surface)
            }
        }
    }

    /// An App whose page can ask for a file, on a surface as the UI's.
    private struct PickingApp {
        let web: WKWebView
        let window: UIWindow
        let surface: UIView

        @MainActor var picks: Bool {
            window.rootViewController?.presentedViewController is UIDocumentPickerViewController
        }

        /// The user taps the page's file field.
        @MainActor func pick() async throws { try await web.evaluateJavaScript("input.click()") }

        /// Back in the turn its picker is first there, not yet on show.
        @MainActor func pickUntilItComesUp() async throws {
            try await pick()
            let end = Date().addingTimeInterval(patience)
            while !picks, Date() < end { await Task.yield() }
            XCTAssertTrue(picks)
        }
    }

    private func withPickingApp(_ body: (PickingApp) async throws -> Void) async throws {
        let path = "/app/notes"
        let instance = try await LoopbackInstance(
            answering: path, with: 200,
            body: """
                <title>0</title><input type=file accept=application/pdf><script>
                let cancelled = 0; const input = document.querySelector('input');
                input.addEventListener('cancel', () => { document.title = cancelled += 1 })
                </script>
                """)
        defer { instance.close() }
        let runner = try runner(on: instance, opening: path, scope: .app(target: path))
        defer { runner.stop() }
        try await runner.start()
        let web = try XCTUnwrap(runner.view as? WKWebView)
        let window = try XCTUnwrap(web.window)
        let surface = UIView(frame: window.bounds)
        window.addSubview(surface)
        defer { surface.removeFromSuperview() }
        surface.addSubview(web)
        try await body(PickingApp(web: web, window: window, surface: surface))
    }

    /// The code the open fails with when the instance answers `path` with
    /// `status`, once the view is signed in.
    private func code(
        opening path: String, scope: (String) -> WebSurface.Scope, status: Int, body: String = "<p>No page"
    ) async throws -> String? {
        let instance = try await LoopbackInstance(answering: path, with: status, body: body)
        defer { instance.close() }
        let runner = try runner(on: instance, opening: path, scope: scope(path))
        defer { runner.stop() }
        do {
            try await runner.start()
            return nil
        } catch let failure as AppOpenFailure {
            XCTAssertTrue(
                instance.asked.contains(path), "\(path) with \(status): \(failure.message) Asked for \(instance.asked).")
            return failure.code
        }
    }

    /// A view for the page at `path`, in the app's window. The app's own limit
    /// is too short for CI's Simulator.
    func runner(
        on instance: LoopbackInstance, opening path: String, scope: WebSurface.Scope,
        startLimit: TimeInterval = patience, end: @escaping (String) -> Void = { _ in },
        openOutside: @escaping (URL) -> Void = { _ in }, openLink: @escaping (URL) -> Void = { _ in },
        downloads: Downloads? = nil
    ) throws -> WebAppRunner {
        let origin = instance.origin
        let handoff = try XCTUnwrap(
            WebHandoff(
                origin: origin, url: origin + WebHandoff.consumePath, ticket: String(repeating: "a", count: 43),
                expiresAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(60)),
                completionUrl: origin + WebHandoff.completionPath))
        let runner = WebAppRunner(
            origin: origin, handoff: handoff, scope: scope, page: origin + path, end: end,
            openOutside: openOutside, openLink: openLink,
            downloads: downloads ?? DownloadsTests.downloads(), startLimit: startLimit)
        let window = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first }.first)
        runner.view.frame = window.bounds
        window.addSubview(runner.view)
        return runner
    }
}

/// An instance on loopback that takes the sign-in and has one more page, and
/// `/hop`, which leads to an App's screen. A page answered with 303 leads to
/// the address in its body.
final class LoopbackInstance: @unchecked Sendable {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "loopback-instance")
    private let page: (path: String, status: Int, body: String)
    private var paths: [String] = []
    private var heads: [String] = []
    /// More it answers: the head's own lines and the body, by path.
    private let files: [String: (head: String, body: String)]
    /// Paths it answers only once `release` runs.
    private var slow: Set<String> = []
    private var waiting: [() -> Void] = []

    var origin: String { "http://127.0.0.1:\(listener.port!.rawValue)" }
    /// The paths it was asked for.
    var asked: [String] { queue.sync { paths } }
    /// The heads of those requests.
    var requests: [String] { queue.sync { heads } }

    init(
        answering path: String, with status: Int, body: String, files: [String: (head: String, body: String)] = [:]
    ) async throws {
        page = (path, status, body)
        self.files = files
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { [weak self] in self?.serve($0) }
        try await withCheckedThrowingContinuation { (ready: CheckedContinuation<Void, Error>) in
            listener.stateUpdateHandler = { [listener] state in
                switch state {
                case .ready: ready.resume()
                case .failed(let error): ready.resume(throwing: error)
                default: return
                }
                listener.stateUpdateHandler = nil
            }
            listener.start(queue: queue)
        }
    }

    func close() { listener.cancel() }
    func hold(_ path: String) { _ = queue.sync { slow.insert(path) } }
    func release() {
        queue.sync {
            slow = []
            waiting.forEach { $0() }
            waiting = []
        }
    }

    private func serve(_ connection: NWConnection) {
        connection.start(queue: queue)
        read(connection, Data())
    }

    /// Answers once the whole request is in: its head, and the body of the
    /// sign-in's POST.
    private func read(_ connection: NWConnection, _ before: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, ended, error in
            guard let self, let data, error == nil else { return connection.cancel() }
            let request = before + data
            guard let head = request.range(of: Data("\r\n\r\n".utf8)) else {
                return ended ? connection.cancel() : self.read(connection, request)
            }
            let lines = String(decoding: request[..<head.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
            let length = lines.first { $0.lowercased().hasPrefix("content-length:") }
                .flatMap { Int($0.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)) } ?? 0
            if request.count - request.distance(from: request.startIndex, to: head.upperBound) < length, !ended {
                return self.read(connection, request)
            }
            let path = lines[0].split(separator: " ").dropFirst().first.map(String.init) ?? ""
            self.paths.append(path)
            self.heads.append(lines.joined(separator: "\n"))
            let answer = {
                connection.send(
                    content: Data(self.answer(path, lines).utf8), completion: .contentProcessed { _ in connection.cancel() })
            }
            if self.slow.contains(path) { self.waiting.append(answer) } else { answer() }
        }
    }

    private func answer(_ path: String, _ head: [String]) -> String {
        // As the instance: its cookie counts there only for a request of its own pages.
        if path.contains("/hook"), !head.contains(where: { $0.lowercased() == "sec-fetch-site: same-origin" }) {
            return "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        }
        if let file = files[path] {
            return "HTTP/1.1 \(file.head)\r\nContent-Length: \(file.body.utf8.count)\r\nConnection: close\r\n\r\n\(file.body)"
        }
        let (status, location, body): (Int, String, String) =
            switch path {
            case WebHandoff.consumePath: (303, "Location: \(WebHandoff.completionPath)\r\n", "")
            case WebHandoff.completionPath: (200, "", "<p>Signed in")
            case page.path where page.status == 303: (303, "Location: \(page.body)\r\n", "")
            case page.path: (page.status, "", page.body)
            case "/hop": (303, "Location: /app/notes\r\n", "")
            default: (404, "", "")
            }
        return "HTTP/1.1 \(status) X\r\nContent-Type: text/html\r\n\(location)Content-Length: \(body.utf8.count)\r\n"
            + "Connection: close\r\n\r\n\(body)"
    }
}
