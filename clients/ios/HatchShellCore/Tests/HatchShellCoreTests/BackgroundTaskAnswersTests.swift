import Foundation
import XCTest

@testable import HatchAppCore
@testable import HatchShellCore

/// What a background task comes to by what its instance really answers: the
/// platform's `GetApp` and `GetAppPackage` on the wire, through the client,
/// the App's package and the task's outcome.
@MainActor
final class BackgroundTaskAnswersTests: XCTestCase {
    /// `GetApp` and `GetAppPackage`, played request by request. A request
    /// that gets nil hangs until its own timeout, as one into a network that
    /// drops packets does.
    private final class Instance: HTTPTransport, @unchecked Sendable {
        var app: HTTPResponse?
        var package: HTTPResponse?
        /// How long requests hung, and the methods asked for.
        var hung: TimeInterval = 0
        var asked: [String] = []
        /// `GetApp`'s answer goes on and on.
        var trickles = false

        func send(_ request: HTTPRequest) async throws -> HTTPResponse {
            let method = request.url.lastPathComponent
            asked.append(method)
            switch method {
            case "GetApp":
                if trickles { try await Task.sleep(nanoseconds: 30_000_000_000) }
                return try answer(app, request)
            case "GetAppPackage": return try answer(package, request)
            default: return json(200, ["initialized": true, "rootPublicKeys": ["root"]])
            }
        }

        private func answer(_ response: HTTPResponse?, _ request: HTTPRequest) throws -> HTTPResponse {
            guard let response else {
                hung += request.timeout
                throw URLError(.timedOut)
            }
            return response
        }

        func lines(_ request: HTTPRequest, _ line: @Sendable (String) -> Bool) async throws -> HTTPResponse {
            throw URLError(.unsupportedURL)
        }
    }

    private var root: URL!
    private var instance: Instance!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        instance = Instance()
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: root) }

    private var client: PlatformClient {
        PlatformClient(origin: URL(string: "https://one.example")!, credential: { "t" }, transport: instance)
    }

    /// The outcome of a task's run in an engine of its own, up to the start
    /// of the App.
    private func run() async -> BackgroundTaskResult? {
        struct Source: AppPackageSource {
            let client: PlatformClient
            func describe(_ appId: String, timeout: TimeInterval) async throws -> AppDescription {
                try await client.describeApp(appId, timeout: timeout)
            }
            func runtimeTrust() async throws -> RuntimeTrust {
                RuntimeTrust(initialized: true, roots: ["root"], revocations: nil, revocationSequence: 0)
            }
            func download(_ appId: String, to file: URL) async throws -> AppPackageInfo {
                try await client.downloadPackage(appId: appId, to: file, hasher: NoHash())
            }
        }
        struct NoHash: PackageHasher {
            mutating func update(_ data: Data) {}
            func hexDigest() -> String { "" }
        }
        let trust = InstanceTrust(
            directory: root.appendingPathComponent("instance"), makeStore: { try FakeStore(directory: $0) })
        let packages = AppPackages(directory: root.appendingPathComponent("apps"), trust: trust)
        do {
            _ = try await packages.openHeadless(
                "a1", capability: BackgroundTasks.capability, source: Source(client: client))
            return nil
        } catch {
            return BackgroundTaskResult(.refused(error), accepted: false)
        }
    }

    private func check() async -> BackgroundTaskResult? {
        await BackgroundTaskResult.behindFailure(of: "a1", within: 6) { [client] in try await client.describeApp("a1") }
    }

    /// `GetApp`'s answer as the platform writes it; with no runtime, that of
    /// an App with no live deployment.
    private func described(
        _ runtime: String?, grants: [String] = [BackgroundTasks.capability], status: String = "deployed"
    ) -> HTTPResponse {
        let native = runtime == "native"
        let frontend: [String: Any]? = runtime.map {
            [
                "runtime": $0, "nshVersion": native ? "0.11.0" : NSNull(), "packageBuild": native ? 3 : NSNull(),
                "nativeGrants": native ? grants.map { ["capability": $0, "params": [:]] } : [],
            ]
        }
        let view: [String: Any] = [
            "id": "a1", "slug": "notes", "name": "Notes", "status": runtime == nil ? "draft" : status,
            "capabilities": [], "currentDeploymentId": runtime == nil ? NSNull() : "d1",
            "frontend": frontend ?? NSNull(),
        ]
        return json(200, ["resource": ["view": view]])
    }

    /// A failed unary call, and the end of a failed stream.
    private func error(_ code: String, _ publicCode: String? = nil) -> [String: Any] {
        ["code": code, "message": "No.", "details": publicCode.map { [["debug": ["code": $0]]] } ?? []]
    }

    private func refusedStream(_ publicCode: String) -> HTTPResponse {
        let end = try! JSONSerialization.data(withJSONObject: ["error": error("failed_precondition", publicCode)])
        return HTTPResponse(status: 200, body: envelope(end, flags: 2))
    }

    /// Such an App never registers again, so its list would stay for good,
    /// and have the device woken for it.
    func testAnAppThatIsNoLongerNativeOrNotLiveLosesItsList() async {
        for (runtime, refusal) in [
            ("web", "APP_NOT_NATIVE"), (nil, "APP_NOT_DEPLOYED"),
            // Native and live, without what its package is made from: only
            // another deployment changes that.
            ("native", "APP_PACKAGE_UNAVAILABLE"),
            // Deployed anew between the two calls.
            ("native", "APP_NOT_NATIVE"),
        ] {
            instance.app = described(runtime)
            instance.package = refusedStream(refusal)
            let result = await run()
            XCTAssertEqual(result, .gone, refusal)
        }
    }

    /// One that hangs is as good as one that refuses: its other tasks are
    /// left out, and the rest of the time goes to other instances. Also of
    /// the shortest run, whose own end would else come first.
    func testAnInstanceThatHangsIsLeftOutInTimeForAnother() async {
        instance.app = nil
        let result = await run()
        XCTAssertEqual(result, .unreachable)
        let hung = Int(instance.hung * 1000)
        XCTAssertLessThan(hung, BackgroundSchedule.leastTime - BackgroundTaskCenter.spare)
        XCTAssertGreaterThanOrEqual(BackgroundSchedule.runLimit - 2 * hung, BackgroundSchedule.leastTime)
    }

    /// An answer that never ends resets the request's own timeout with every
    /// byte: the time for it is counted by the clock.
    func testAnAnswerThatTricklesInIsLeftOutToo() async {
        instance.app = described("native")
        instance.trickles = true
        let started = Date()
        let result = await BackgroundTaskResult.behindFailure(of: "a1", within: 0.2) { [client] in
            try await client.describeApp("a1", timeout: 0.2)
        }
        XCTAssertEqual(result, .unreachable)
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
    }

    /// The App was open and its task failed: a word of the platform on the
    /// App is an answer, and only silence leaves the instance out.
    func testAFailureIsTheAppsOwnOnlyWhenThePlatformStillHasTheApp() async {
        for (answer, result) in [
            (described("native"), nil),
            (json(404, error("not_found", "NOT_FOUND")), .gone),
            (json(404, ["error": "no such page"]), .unreachable),
            (json(401, error("unauthenticated")), .unreachable),
            (nil, .unreachable),
            (described("native", grants: []), .gone),
            (described("native", status: "archived"), .gone),
            (described("web"), .gone),
        ] as [(HTTPResponse?, BackgroundTaskResult?)] {
            instance.app = answer
            let checked = await check()
            XCTAssertEqual(checked, result, String(decoding: answer?.body ?? Data(), as: UTF8.self))
        }
    }
}
