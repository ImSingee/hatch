import Foundation
import HatchAppCore
import XCTest

@testable import HatchShellCore

/// The theme each App of a signed-in engine is drawn in
/// (`docs/app-native-runtime.md`, "Themes in the native hosts").
@MainActor
final class EngineThemesTests: XCTestCase {
    /// `/api/theme/native` of an instance: a background per App id, "" for the
    /// user's own.
    final class Themes: HTTPTransport, @unchecked Sendable {
        private let lock = NSLock()
        private var backgrounds: [String: String] = ["": "#edebe6"]
        private var asked: [String] = []
        /// Holds each answer until the test opens it.
        var gate: Gate?
        /// The App whose next answer is held.
        private var heldApp: String?
        private let holding = Gate()

        func hold(_ app: String) { lock.withLock { heldApp = app } }
        func release() { holding.open() }

        subscript(app: String) -> String? {
            get { lock.withLock { backgrounds[app] } }
            set { lock.withLock { backgrounds[app] = newValue } }
        }
        var reads: [String] { lock.withLock { asked } }

        func send(_ request: HTTPRequest) async throws -> HTTPResponse {
            let address = URLComponents(url: request.url, resolvingAgainstBaseURL: false)
            guard address?.path == "/api/theme/native" else { return json(200, [:]) }
            let app = address?.queryItems?.first { $0.name == "app" }?.value ?? ""
            let (background, held) = lock.withLock {
                asked.append(app)
                let held = app == heldApp ? holding : nil
                heldApp = app == heldApp ? nil : heldApp
                return (backgrounds[app], held)
            }
            try await gate?.wait()
            try await held?.wait()
            guard let background else { return json(503, [:]) }
            return json(
                200,
                [
                    "appearance": background < "#8" ? "dark" : "light", "key": background,
                    "theme": ["cssVars": ["light": ["background": background]]],
                ])
        }

        func lines(_ request: HTTPRequest, _ line: @Sendable (String) -> Bool) async throws -> HTTPResponse {
            try await send(request)
        }
    }

    let origin = InstanceHostTests.origin
    let served = Themes()
    var instances: InstanceHost!
    var events: PlatformEngineHostTests.Events!
    var services: PlatformEngineHostTests.Services!
    var launcher: AppSessionsTests.Launcher!
    var sessions: AppSessions!
    var directory: URL!
    var delegate: RecordingDelegate!

    override func setUp() async throws {
        let storage = MemoryStorage()
        storage.records = try JSONEncoder().encode(
            InstanceHost.Saved(
                instances: [
                    .init(origin: origin, user: HostUser(id: "u1", name: "Avery", email: nil), expired: false)
                ], current: origin))
        storage.tokens[origin] = "token-1"
        instances = InstanceHost(
            storage: storage, client: InstanceClient(transport: served), clock: VirtualClock(), allowLoopbackHTTP: false)
        delegate = RecordingDelegate()
        instances.delegate = delegate
        services = .init()
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let made = directory!
        addTeardownBlock { try? FileManager.default.removeItem(at: made) }
    }

    /// An engine on the instance, as the app starts one.
    func engine(standalone: StandaloneLinks? = nil) -> PlatformEngineHost {
        events = .init()
        launcher = .init()
        sessions = AppSessions(launcher: launcher, limit: 3) { _, _ in }
        let engine = PlatformEngineHost(
            role: .signedIn(origin: origin), instances: instances, client: InstanceClient(transport: served),
            events: events, services: services, hostVersion: "1.0", standalone: standalone, accountDirectory: directory)
        engine.apps = sessions
        engine.start()
        return engine
    }

    /// Opens a native App whose theme was read as it started.
    @discardableResult
    func open(_ appId: String, in engine: PlatformEngineHost) async throws -> AppSessionsTests.Runner {
        launcher.package = RunningPackage(appId: appId, build: 1, sha256: "x")
        _ = await sessions.open(AppOpenRequest(appId: appId))
        _ = await engine.themes?.theme(of: appId)
        return try XCTUnwrap(launcher.runners.last)
    }

    func until(_ done: @escaping () -> Bool) async throws {
        for _ in 0..<1000 where !done() { try await Task.sleep(nanoseconds: 5_000_000) }
        let reached = done()
        XCTAssertTrue(reached)
    }

    func testAnAppHasTheThemeItsUserGaveIt() async throws {
        served["a1"] = "#101418"
        let engine = engine()
        // Two of its widgets that start together share a read.
        engine.themes?.startsApp("a1")
        engine.themes?.startsApp("a1")
        let app = await engine.themes?.theme(of: "a1")
        XCTAssertEqual(app?.key, "#101418")
        XCTAssertEqual(engine.themes?.starting("a1")?.ground, ThemeGround(background: "#101418", isDark: true))
        let own = try await engine.answer(.themeGet, nil) as? [String: Any]
        XCTAssertEqual(
            ((own?["theme"] as? [String: Any])?["cssVars"] as? [String: [String: String]])?["light"]?["background"],
            "#edebe6")
        XCTAssertEqual(served.reads.sorted(), ["", "a1"])
    }

    /// The theme an App and its widgets are started with is the one
    /// `hatch.theme.get` answers there, once it is read.
    func testAnAppStartsInItsOwnThemeOrTheUsersUntilThatIsRead() async throws {
        served["a1"] = "#101418"
        let engine = engine()
        _ = await engine.themes?.ownTheme()
        XCTAssertEqual(engine.themes?.starting("a1")?.key, "#edebe6")
        engine.themes?.startsApp("a1")
        let answered = await engine.themes?.theme(of: "a1")
        XCTAssertEqual(answered?.key, "#101418")
        XCTAssertEqual(engine.themes?.starting("a1"), answered)
    }

    func testAnAppWhoseThemeDoesNotReadGetsTheUsers() async throws {
        let engine = engine()
        engine.themes?.startsApp("a1")
        let theme = await engine.themes?.theme(of: "a1")
        XCTAssertEqual(theme?.key, "#edebe6")
    }

    /// After a change in the platform UI, and when the app comes back: the
    /// phone hears of none made elsewhere.
    func testOnlyTheAppWhoseThemeChangedHearsOfIt() async throws {
        (served["a1"], served["a2"]) = ("#101418", "#fdf6e3")
        let engine = engine()
        let one = try await open("a1", in: engine)
        let two = try await open("a2", in: engine)
        try await until { [self] in events.sent.count == 1 }
        served["a2"] = "#22242c"
        engine.refreshThemes()
        try await until { [self] in two.themes.last?.key == "#22242c" }
        try await until { [self] in served.reads.count == 6 }
        XCTAssertFalse(one.themes.contains { $0.key == "#22242c" })
        let heard = one.themes.count
        // The platform UI asked: it hears of its own theme, new or not.
        served["a1"] = "#30343c"
        _ = try await engine.answer(.themeChanged, nil)
        try await until { [self] in one.themes.last?.key == "#30343c" && events.sent.count == 2 }
        XCTAssertEqual(one.themes.count, heard + 1)
        XCTAssertEqual(two.themes.last?.key, "#22242c")
    }

    /// An App reads its theme once: one that changed until its session is
    /// there is sent to it.
    func testAThemeReadWhileTheAppStartsReachesIt() async throws {
        served["a1"] = "#101418"
        let engine = engine()
        _ = await engine.themes?.theme(of: "a1")
        served["a1"] = "#fdf6e3"
        let gate = Gate()
        launcher.gate = gate
        launcher.package = RunningPackage(appId: "a1", build: 1, sha256: "x")
        let opened = Task { await sessions.open(AppOpenRequest(appId: "a1")) }
        try await until { [self] in !launcher.launched.isEmpty }
        engine.themes?.startsApp("a1")
        try await until { [self] in engine.themes?.current("a1")?.key == "#fdf6e3" }
        gate.open()
        _ = await opened.value
        XCTAssertEqual(launcher.runners.first?.themes.map(\.key), ["#fdf6e3"])
    }

    func testTheStatusBarGoesWithTheAppThatHasTheWholeScreen() async throws {
        served["a1"] = "#101418"
        let engine = engine()
        try await until { [self] in !services.grounds.isEmpty }
        _ = try await engine.answer(.themeShown, ["appId": "a1"])
        try await until { [self] in services.grounds.last == ThemeGround(background: "#101418", isDark: true) }
        _ = try await engine.answer(.themeShown, ["appId": NSNull()])
        XCTAssertEqual(services.grounds.last, .builtIn)
    }

    /// Most Apps follow the user's theme: what was read of them before is not
    /// what they start in after it changed.
    func testAnAppThatDidNotRunStartsInTheUsersNewTheme() async throws {
        for app in ["", "a1", "a2", "a3"] { served[app] = "#fdf6e3" }
        let first = engine()
        _ = await first.themes?.theme(of: "a1")
        _ = await first.themes?.theme(of: "a2")
        _ = try await first.answer(.themeShown, ["appId": "a2"])
        // One that starts meanwhile: its read is of before, and ends after.
        served.hold("a3")
        first.themes?.startsApp("a3")
        try await until { [self] in served.reads.contains("a3") }
        for app in ["", "a1", "a2", "a3"] { served[app] = "#101418" }
        _ = try await first.answer(.themeChanged, nil)
        let dark = ThemeGround(background: "#101418", isDark: true)
        try await until { [self] in services.grounds.last == dark && first.themes?.current("a2")?.key == "#101418" }
        served.release()
        try await until { first.themes?.current("a3")?.key == "#101418" }
        let started = await first.themes?.theme(of: "a1")
        XCTAssertEqual(started?.key, "#101418")
        first.stop()

        // One the user gives a theme on its page, which only an earlier
        // process ran.
        let next = engine()
        _ = await next.themes?.ownTheme()
        served["a1"] = "#22242c"
        _ = try await next.answer(.themeChanged, nil)
        try await until { next.themes?.current("a1")?.key == "#22242c" }
    }

    /// The next start draws an App in its theme at once. A sign-out takes it,
    /// and no read that ends later brings it back.
    func testTheThemeAnAppHadLastIsKeptUntilTheSignOut() async throws {
        served["a1"] = "#101418"
        let first = engine()
        _ = await first.themes?.theme(of: "a1")
        first.stop()
        served["a1"] = nil
        let second = engine()
        XCTAssertEqual(second.themes?.current("a1")?.key, "#101418")

        served["a1"] = "#fdf6e3"
        let gate = Gate()
        served.gate = gate
        second.themes?.startsApp("a1")
        try await until { [self] in served.reads.filter { $0 == "a1" }.count == 2 }
        let directory = directory!
        services.onSignedOut = { try? FileManager.default.removeItem(at: directory) }
        let signedOut = Task { try await second.answer(.sessionSignOut, nil) }
        try await until { [self] in !services.signedOut.isEmpty }
        gate.open()
        _ = try await signedOut.value
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
    }

    func testTheAppMadeForOneAppIsDrawnInItsTheme() async throws {
        served["a1"] = "#101418"
        let app = try XCTUnwrap(
            StandaloneApp(
                reading: Data(
                    #"{"version":1,"app":{"origin":"\#(origin)","id":"a1","slug":"todo","name":"To do"}}"#.utf8)))
        let links = StandaloneLinks(app: app, defaults: UserDefaults(suiteName: UUID().uuidString)!)
        let first = engine(standalone: links)
        try await until { [self] in services.grounds.last?.isDark == true }
        XCTAssertEqual(served.reads, ["a1"])
        first.stop()
        // The next launch is dark before anything answered.
        services.grounds = []
        served.gate = Gate()
        let second = engine(standalone: links)
        XCTAssertEqual(services.grounds.map(\.isDark), [true])
        XCTAssertFalse(second.handled.contains(.themeShown))
    }
}
