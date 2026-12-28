import Foundation
import HatchAppCore
import XCTest

@testable import HatchShellCore

/// One engine's calls: what each role gets, and what the host does for a
/// signed-in engine (sign-out, a refused token, the foreground check, the
/// theme) and for the picker.
@MainActor
final class PlatformEngineHostTests: XCTestCase {
    final class Events: EngineEvents {
        var sent: [(String, Any?)] = []
        var hellos: [Int?] = []
        func send(_ event: String, _ data: Any?) { sent.append((event, data)) }
        func helloReceived(contractMajor: Int?) { hellos.append(contractMajor) }
        func names() -> [String] { sent.map(\.0) }
    }

    final class Services: ShellServices {
        var opened: [(URL, Bool)] = []
        var languages: [String?] = []
        func open(_ url: URL, inApp: Bool) async -> Bool {
            opened.append((url, inApp))
            return true
        }
        var downloads: [[String]] = []
        /// Whether another download may start.
        var takesDownloads = true
        func download(_ url: URL, from origin: String, token: String) -> Bool {
            downloads.append([url.absoluteString, origin, token])
            return takesDownloads
        }
        func showLicenses() -> Bool { true }
        var copied: [String] = []
        func copy(_ text: String) { copied.append(text) }
        func languageChanged(_ language: String?) { languages.append(language) }
        var language: String? { languages.last ?? nil }
        var grounds: [ThemeGround] = []
        func groundRead(_ ground: ThemeGround) { grounds.append(ground) }
        var signedOut: [String] = []
        var onSignedOut: () -> Void = {}
        func appsSignedOut(_ origin: String) {
            onSignedOut()
            signedOut.append(origin)
        }
        var pushCalls: [String] = []
        func pushState(_ origin: String) async -> [String: Any] {
            pushCalls.append("get \(origin)")
            return ["enabled": false, "permission": "prompt"]
        }
        func pushSet(_ origin: String, enabled: Bool) async -> [String: Any] {
            pushCalls.append("set \(origin) \(enabled)")
            return ["enabled": enabled, "permission": "granted"]
        }
        func pushOpenSettings() async -> Bool {
            pushCalls.append("settings")
            return true
        }
        var consents: NativeConsentStore!
        var asked: [DeviceAccount] = []
        var withdrawn: [String] = []
        var withdraws = true
        func consents(_ account: DeviceAccount) throws -> [NativeConsentEntry] {
            asked.append(account)
            return try consents.entries()
        }
        func withdraw(_ account: DeviceAccount, appId: String, capability: String) async -> Bool {
            asked.append(account)
            withdrawn.append("\(appId) \(capability)")
            return withdraws
        }
        var stopped: [String] = []
        func stopServer(_ account: DeviceAccount, session: String) { stopped.append("\(account.user) \(session)") }
        func notificationsDeleted(_ ids: Set<String>, from origin: String) {
            pushCalls.append("deleted \(ids.sorted().joined(separator: ",")) \(origin)")
        }
    }

    let origin = InstanceHostTests.origin
    var instance: InstanceHostTests.Instance!
    var transport: FakeTransport!
    var storage: MemoryStorage!
    var delegate: RecordingDelegate!
    var instances: InstanceHost!
    var events: Events!
    var services: Services!
    /// What `/api/theme/native` answers.
    final class Answer: @unchecked Sendable {
        private let lock = NSLock()
        private var _value: HTTPResponse?
        var value: HTTPResponse? {
            get { lock.withLock { _value } }
            set { lock.withLock { _value = newValue } }
        }
    }
    let themeBox = Answer()
    var themeAnswer: HTTPResponse? {
        get { themeBox.value }
        set { themeBox.value = newValue }
    }

    override func setUp() async throws {
        instance = InstanceHostTests.Instance()
        let played = instance!
        themeAnswer = json(200, ["appearance": "light", "key": "k1", "theme": Self.theme("#111111")])
        let theme = themeBox
        transport = FakeTransport { request in
            request.url.path == "/api/theme/native" ? theme.value : played.answer(request)
        }
        storage = MemoryStorage()
        // A saved session for the instance.
        storage.records = try JSONEncoder().encode(
            InstanceHost.Saved(
                instances: [
                    .init(origin: origin, user: HostUser(id: "u1", name: "Avery", email: nil), expired: false)
                ], current: origin))
        storage.tokens[origin] = "token-1"
        delegate = RecordingDelegate()
        instances = InstanceHost(
            storage: storage, client: InstanceClient(transport: transport), clock: VirtualClock(),
            allowLoopbackHTTP: false)
        instances.delegate = delegate
        events = Events()
        services = Services()
    }

    /// An answer that must be an object.
    func object(_ engine: PlatformEngineHost, _ call: HostContract.Call, _ data: Any?) async throws -> [String: Any] {
        let answer = try await engine.answer(call, data)
        return try XCTUnwrap(answer as? [String: Any], "\(call.rawValue): \(String(describing: answer))")
    }

    nonisolated static func theme(_ primary: String) -> [String: Any] {
        ["cssVars": ["theme": ["radius": "12px"], "light": ["primary": primary]]]
    }

    func engine(_ role: HostContract.Role, consents: Bool = false) -> PlatformEngineHost {
        PlatformEngineHost(
            role: role, instances: instances, client: InstanceClient(transport: transport), events: events,
            services: services, hostVersion: "1.0", consents: consents)
    }

    /// Me shows "App permissions" by the capability: listed only where an App
    /// can be allowed something, and to a signed-in engine only.
    func testConsentsAreTheSignedInAccountsAndListedOnlyWhereTheHostAsksForAny() async throws {
        for (engine, listed) in [
            (engine(.signedIn(origin: origin), consents: true), true), (engine(.signedIn(origin: origin)), false),
            (engine(.picker, consents: true), false),
        ] {
            let hello = try await object(engine, .hello, nil)
            XCTAssertEqual((hello["capabilities"] as? [String])?.contains("consents"), listed)
            for call in [HostContract.Call.consentsList, .consentsWithdraw] {
                XCTAssertEqual(engine.handled.contains(call), listed)
            }
            guard !listed else { continue }
            do {
                _ = try await engine.answer(.consentsList, nil)
                XCTFail("consents.list was answered")
            } catch {}
        }
        let engine = engine(.signedIn(origin: origin), consents: true)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("consents-\(UUID().uuidString)")
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appendingPathComponent(NativeConsentStore.fileName)
        let kept = """
            { "notes": { "alarm": { "params": {}, "at": "2026-12-25T10:00:00Z" } }, "tea": { "health": { "params": { "read": ["steps"] } } } }
            """
        try Data(kept.utf8).write(to: file)
        services.consents = NativeConsentStore(directory: directory)
        let list = try await object(engine, .consentsList, nil)
        XCTAssertEqual(
            NSDictionary(dictionary: list),
            [
                "consents": [
                    ["appId": "notes", "capability": "alarm", "params": [:], "at": "2026-12-25T10:00:00Z"],
                    ["appId": "tea", "capability": "health", "params": ["read": ["steps"]], "at": NSNull()],
                ]
            ])
        // The account is the engine's own, whatever the call names.
        let request = ["appId": "notes", "capability": "alarm", "user": "u2", "origin": "https://other.example.test"]
        for withdrawn in [true, false] {
            services.withdraws = withdrawn
            let answer = try await object(engine, .consentsWithdraw, request)
            XCTAssertEqual(answer["withdrawn"] as? Bool, withdrawn)
        }
        XCTAssertEqual(services.withdrawn, ["notes alarm", "notes alarm"])
        XCTAssertEqual(Set(services.asked), [DeviceAccount(origin: origin, user: "u1")])
        // Those that cannot be read are not none; half a request names none.
        try Data("{".utf8).write(to: file)
        for (call, data) in [
            (HostContract.Call.consentsList, nil), (.consentsWithdraw, ["appId": "notes"]),
        ] as [(HostContract.Call, [String: Any]?)] {
            do {
                _ = try await engine.answer(call, data)
                XCTFail("\(call.rawValue) was answered")
            } catch {}
        }
        XCTAssertEqual(services.withdrawn.count, 2)
    }

    /// A UI that cannot show which Apps have a server, nor end one, hears of
    /// none, and `offersServers` says that no App may have one.
    func testAppsHaveServersOnlyUnderAUIThatShowsThem() async throws {
        for (minor, shown) in [(nil, false), (22, false), (23, true), (30, true)] as [(Int?, Bool)] {
            let engine = engine(.signedIn(origin: origin))
            XCTAssertFalse(engine.offersServers)
            let hello = try await object(engine, .hello, ["contract": ["major": 1, "minor": minor as Any? ?? NSNull()]])
            XCTAssertEqual(engine.offersServers, shown)
            XCTAssertEqual((hello["capabilities"] as? [String])?.contains("servers"), shown)
            events.sent = []
            engine.serversChanged(["s1"])
            XCTAssertEqual(events.names(), shown ? ["hatch.host.servers.changed"] : [])
            guard shown else { continue }
            XCTAssertEqual(
                events.sent[0].1 as? NSDictionary,
                ["servers": [["sessionId": "s1", "reachable": true, "reason": NSNull()]]])
        }
        _ = try await engine(.signedIn(origin: origin)).answer(.serversStop, ["sessionId": "s1", "user": "u2"])
        XCTAssertEqual(services.stopped, ["u1 s1"])
        XCTAssertFalse(engine(.picker).handled.contains(.serversStop))
    }

    /// A build without a central server lists no `announcements`; one with
    /// it lists them to the picker too.
    func testListsAnnouncementsOnlyWithACentralServer() async throws {
        for role in [HostContract.Role.picker, .signedIn(origin: origin)] {
            for served in [false, true] {
                let engine = PlatformEngineHost(
                    role: role, instances: instances, client: InstanceClient(transport: transport), events: events,
                    services: services, hostVersion: "1.0", announcements: served)
                let hello = try await object(engine, .hello, ["contract": ["major": 1, "minor": 12]])
                XCTAssertEqual(engine.uiMinor, 12)
                let listed = try XCTUnwrap(hello["capabilities"] as? [String])
                XCTAssertEqual(listed.contains("announcements"), served)
            }
        }
    }

    func testASignInDiesWithThePickerThatBeganIt() async throws {
        let picker = engine(.picker)
        picker.start()
        let attempt = await instances.beginSignIn(origin)
        XCTAssertNotNil(attempt["attemptId"], "\(attempt)")
        picker.stop()
        // The approval that lands afterwards switches nothing.
        instance.polls = [json(200, ["access_token": "token-late"])]
        await instances.settled()
        XCTAssertTrue(delegate.started.isEmpty)
        XCTAssertEqual(storage.tokens[origin], "token-1")
    }

    func testEachRoleGetsOnlyItsOwnCalls() async throws {
        let picker = engine(.picker)
        let signedIn = engine(.signedIn(origin: origin))
        let offering = engine(.signedIn(origin: origin), consents: true)
        for call in HostContract.Call.allCases {
            // Every call the grant names is served to some role, or listed
            // as not served by this host yet.
            XCTAssertNotEqual(
                picker.handled.contains(call) || offering.handled.contains(call),
                PlatformEngineHost.notServed.contains(call), call.rawValue)
            if call.pickerOnly { XCTAssertFalse(signedIn.handled.contains(call), call.rawValue) }
        }
        XCTAssertTrue(picker.handled.contains(.instancesList))
        XCTAssertFalse(picker.handled.contains(.sessionSignOut))
        XCTAssertFalse(picker.handled.contains(.instancesChoose))
        XCTAssertTrue(signedIn.handled.contains(.instancesChoose))
        // A call the engine may not make is refused before anything runs.
        do {
            _ = try await signedIn.answer(.instancesList, nil)
            XCTFail("a signed-in engine listed the instances")
        } catch {}
        let hello = try await object(picker, .hello, nil)
        XCTAssertEqual(hello["capabilities"] as? [String], ["url.open", "language", "licenses", "instances", "window"])
        XCTAssertTrue(hello["language"] is NSNull)
        let signedInHello = try await object(signedIn, .hello, nil)
        XCTAssertEqual(
            signedInHello["capabilities"] as? [String],
            [
                "url.open", "apps.open", "apps.attach", "apps.close", "widgets", "push", "notifications.deleted",
                "session.signOut", "theme", "appThemes", "language", "licenses", "clipboard.write", "instances.choose", "links",
                "window", "downloads", "pages",
            ])
        // Push is the signed-in instance's, and the switch a boolean.
        _ = try await signedIn.answer(.pushGet, nil)
        _ = try await signedIn.answer(.pushSet, ["enabled": true])
        _ = try await signedIn.answer(.pushOpenSettings, nil)
        // Of its own instance only, whatever else the message says.
        _ = try await signedIn.answer(
            .notificationsDeleted, ["notificationIds": ["n1", 7], "origin": "https://other.example.test"])
        XCTAssertEqual(
            services.pushCalls, ["get \(origin)", "set \(origin) true", "settings", "deleted n1 \(origin)"])
        // A post names a hundred at most: the rest is dropped.
        let many = (0..<101).map { "m\($0)" }
        _ = try await signedIn.answer(.notificationsDeleted, ["notificationIds": many])
        XCTAssertEqual(
            services.pushCalls.last, "deleted \(many.dropLast().sorted().joined(separator: ",")) \(origin)")
        do {
            _ = try await signedIn.answer(.pushSet, ["enabled": 1])
            XCTFail("push.set took a number")
        } catch {}
        do {
            _ = try await picker.answer(.pushGet, nil)
            XCTFail("the picker read push")
        } catch {}
        // An App host call this host does not serve answers with the flat
        // envelope of `docs/app-native-runtime.md`, not a rejection.
        let opened = try await object(signedIn, .navOpen, ["url": "/apps/notes"])
        XCTAssertEqual(opened["ok"] as? Bool, false)
        XCTAssertEqual(opened["code"] as? String, "unimplemented")
        XCTAssertNotNil(opened["message"] as? String)
        XCTAssertNil(opened["error"])
    }

    func testThePickerGetsNoSessionAndOnlyItHearsSignInsEnd() async throws {
        let picker = engine(.picker)
        let answer = try await picker.answer(.sessionGet, nil)
        XCTAssertTrue(answer is NSNull)
        picker.signInEnded("a1", outcome: "denied")
        engine(.signedIn(origin: origin)).signInEnded("a1", outcome: "denied")
        XCTAssertEqual(events.names(), ["hatch.host.signIn.ended"])
        // A stopped engine hears nothing more and answers nothing.
        picker.stop()
        picker.signInEnded("a2", outcome: "failed")
        XCTAssertEqual(events.sent.count, 1)
        do {
            _ = try await picker.answer(.instancesList, nil)
            XCTFail("a stopped engine was answered")
        } catch {}
    }

    func testAStoppedEngineEndsItsAppsAndOpensNoMore() async throws {
        let engine = engine(.signedIn(origin: origin))
        let launcher = AppSessionsTests.Launcher()
        var closed: [String] = []
        let apps = AppSessions(launcher: launcher, limit: 3) { _, reason in closed.append(reason) }
        engine.apps = apps
        _ = try await object(engine, .appsOpen, ["appId": "a1", "surface": "app"])
        engine.stop()
        XCTAssertEqual(closed, ["signed_out"])
        XCTAssertTrue(launcher.runners[0].stopped)
        let late = await apps.open(AppOpenRequest(appId: "a2"))
        XCTAssertNil(late["sessionId"])
        // The picker opens no App.
        XCTAssertFalse(self.engine(.picker).handled.contains(.appsOpen))
    }

    func testSignOutRevokesThenSignsTheEngineOutAndStartsThePicker() async throws {
        let engine = engine(.signedIn(origin: origin))
        let launcher = AppSessionsTests.Launcher()
        let events = events!
        let apps = AppSessions(launcher: launcher, limit: 3) { id, reason in
            events.send(HostContract.Event.appsClosed.rawValue, ["sessionId": id, "reason": reason])
        }
        engine.apps = apps
        let opened = try await object(engine, .appsOpen, ["appId": "a1", "surface": "app", "route": ""])
        let sessionId = try XCTUnwrap(opened["sessionId"] as? String)
        let session = try await object(engine, .sessionGet, nil)
        XCTAssertEqual(session["token"] as? String, "token-1")
        let answer = try await object(engine, .sessionSignOut, nil)
        XCTAssertEqual(answer["signedOut"] as? Bool, true)
        XCTAssertEqual(delegate.signedOut, [origin])
        XCTAssertEqual(instance.revoked, ["token-1"])
        XCTAssertNil(storage.tokens[origin])
        // The App sessions end first, then the UI hears it is signed out.
        XCTAssertEqual(events.names().suffix(2), ["hatch.host.apps.closed", "hatch.host.session.changed"])
        let closed = events.sent.suffix(2).first?.1 as? [String: Any]
        XCTAssertEqual(closed?["sessionId"] as? String, sessionId)
        XCTAssertEqual(closed?["reason"] as? String, "signed_out")
        XCTAssertTrue(launcher.runners[0].stopped)
        XCTAssertEqual(services.signedOut, [origin])
        XCTAssertTrue(events.sent.last?.1 is NSNull)
        XCTAssertEqual(delegate.started, [.picker])
        // Still saved, signed out.
        let listed = (instances.list()["instances"] as? [[String: Any]])?.first
        XCTAssertEqual(listed?["origin"] as? String, origin)
        XCTAssertTrue(listed?["user"] is NSNull)
    }

    /// A sign-out ends the App sessions and deletes what Apps saved before
    /// it forgets the session, and from its start no engine gets the
    /// session: a screen rebuilt meanwhile starts the picker, and a sign-in
    /// to the instance waits until the sign-out is over.
    func testASignOutCleansUpWhereNoEngineGetsTheSession() async throws {
        let engine = engine(.signedIn(origin: origin))
        let launcher = AppSessionsTests.Launcher()
        let apps = AppSessions(launcher: launcher, limit: 3) { _, _ in }
        engine.apps = apps
        _ = try await object(engine, .appsOpen, ["appId": "a1", "surface": "app", "route": ""])
        // Held at its push step, after the clean-up.
        let gate = Gate()
        delegate.signingOut = gate
        let signingOut = Task { try await object(engine, .sessionSignOut, nil) }
        await gate.waiting()
        XCTAssertTrue(launcher.runners[0].stopped)
        XCTAssertEqual(services.signedOut, [origin])
        XCTAssertEqual(instance.revoked, [])
        XCTAssertNil(instances.session(for: origin))
        XCTAssertEqual(instances.launchRole, .picker)
        let late = await apps.open(AppOpenRequest(appId: "a2"))
        XCTAssertNil(late["sessionId"])
        let waits = expectation(description: "the sign-in waits")
        instances.waitsForSignOut = { waits.fulfill() }
        let signIn = Task { await instances.beginSignIn(origin) }
        await fulfillment(of: [waits], timeout: 5)
        XCTAssertFalse(transport.paths().contains("/api/auth/device/code"))
        gate.open()
        let answer = try await signingOut.value
        XCTAssertEqual(answer["signedOut"] as? Bool, true)
        XCTAssertEqual(instance.revoked, ["token-1"])
        _ = await signIn.value
        XCTAssertTrue(transport.paths().contains("/api/auth/device/code"))
        XCTAssertEqual(launcher.launched.map(\.appId), ["a1"])
    }

    /// An open the host cannot read is answered `not_found`, not refused:
    /// the UI handles every open's answer the same way.
    func testAMalformedOpenAnswersNotFound() async throws {
        let engine = engine(.signedIn(origin: origin))
        let launcher = AppSessionsTests.Launcher()
        engine.apps = AppSessions(launcher: launcher, limit: 3) { _, _ in }
        for input in [[:], ["appId": "", "surface": "app"], ["appId": 7, "surface": "app"], ["appId": "a1"]] as [[String: Any]] {
            let answer = try await object(engine, .appsOpen, input)
            XCTAssertEqual((answer["error"] as? [String: Any])?["code"] as? String, "not_found", "\(input)")
        }
        XCTAssertTrue(launcher.launched.isEmpty)
    }

    /// A page of the instance opens by its path, checked again here;
    /// each open is a session of its own.
    func testOpensOnlyThePagesTheAppShows() async throws {
        let engine = engine(.signedIn(origin: origin))
        let launcher = AppSessionsTests.Launcher()
        let apps = AppSessions(launcher: launcher, limit: 3) { _, _ in }
        engine.apps = apps
        for path in ["/api/rpc", "/app/notes", "//evil.example", "/login", "settings", 7, NSNull()] as [Any] {
            let answer = try await object(engine, .appsOpen, ["surface": "page", "path": path])
            XCTAssertEqual((answer["error"] as? [String: Any])?["code"] as? String, "not_found", "\(path)")
        }
        let first = try await object(engine, .appsOpen, ["surface": "page", "path": "/passkeys/add"])
        let second = try await object(engine, .appsOpen, ["surface": "page", "path": "/passkeys/add"])
        XCTAssertNotNil(first["sessionId"])
        XCTAssertNotEqual(first["sessionId"] as? String, second["sessionId"] as? String)
        XCTAssertEqual(launcher.pages, ["/passkeys/add", "/passkeys/add"])
        XCTAssertEqual(apps.sessionIds.count, 2)
    }

    /// The UI also closes an App to start it again: only `byUser` stops what
    /// the App plays.
    func testACloseSaysWhetherItIsTheUsers() async throws {
        let engine = engine(.signedIn(origin: origin))
        let launcher = AppSessionsTests.Launcher()
        let apps = AppSessions(launcher: launcher, limit: 3) { _, _ in }
        engine.apps = apps
        for (more, byUser) in [("", false), (#","byUser":true"#, true), (#","byUser":false"#, false)] {
            _ = try await object(engine, .appsOpen, ["appId": "a1", "surface": "app", "route": ""])
            let sent = Data(#"{"sessionId":"\#(apps.sessionIds[0])"\#(more)}"#.utf8)
            _ = try await engine.answer(.appsClose, JSONSerialization.jsonObject(with: sent))
            XCTAssertTrue(apps.sessionIds.isEmpty)
            XCTAssertEqual(launcher.runners.last?.userClosed, byUser, more)
        }
    }

    func testAnEngineHasItsAnswerBeforeItIsReplaced() async throws {
        let engine = engine(.signedIn(origin: origin))
        await engine.reply(
            .sessionSignOut, nil, resolve: { [delegate] in delegate!.log.append("answered \(String(describing: $0))") },
            reject: { XCTFail($0) })
        XCTAssertEqual(delegate.log.count, 2, "\(delegate.log)")
        XCTAssertTrue(delegate.log.first?.hasPrefix("answered") == true, "\(delegate.log)")
        XCTAssertEqual(delegate.log.last, "start picker")
        // A sign-in the picker began outlives the call: its approval still
        // starts the instance.
        let picker = self.engine(.picker)
        await picker.reply(.signInBegin, ["origin": origin], resolve: { _ in }, reject: { XCTFail($0) })
        instance.polls = [json(200, ["access_token": "token-2"])]
        await instances.settled()
        XCTAssertEqual(delegate.started.last, .signedIn(origin: origin))
    }

    /// Lets what a report started go on until `done`, or for as long as it
    /// could take.
    private func yields(until done: () -> Bool) async {
        for _ in 0..<500 where !done() { await Task.yield() }
    }

    func testARefusedTokenEndsTheSessionOnlyWhenItIsTheSavedOne() async throws {
        let engine = engine(.signedIn(origin: origin))
        instance.statusFor["token-1"] = json(401, ["code": "unauthenticated"])
        // Another token, or another instance, changes nothing.
        _ = try await engine.answer(.sessionExpired, ["origin": origin, "token": "older"])
        _ = try await engine.answer(.sessionExpired, ["origin": "https://other.example.test", "token": "token-1"])
        for _ in 0..<20 { await Task.yield() }
        XCTAssertEqual(transport.paths(), [])
        // The origin as the UI writes it, spelled differently.
        _ = try await engine.answer(.sessionExpired, ["origin": "HTTPS://Hatch.Example.test:443", "token": "token-1"])
        await yields { !self.delegate.started.isEmpty }
        XCTAssertEqual(delegate.started, [.picker])
        XCTAssertTrue(instances.sessionAnswer(for: origin) is NSNull)
        let listed = (instances.list()["instances"] as? [[String: Any]])?.first
        XCTAssertEqual(listed?["expired"] as? Bool, true)
    }

    /// An App's backend, or a reverse proxy, may answer 401 too: only what
    /// `AuthService.GetStatus` says ends the session, asked once for the
    /// refusals that come together.
    func testARefusalEndsTheSessionOnlyOnceTheInstanceConfirmsIt() async throws {
        let engine = engine(.signedIn(origin: origin))
        for answer in [
            json(200, ["session": ["user": ["id": "u1", "name": "Avery", "email": nil]]]),
            HTTPResponse(status: 401, body: Data("<html>Sign in to the proxy</html>".utf8)),
            HTTPResponse(status: 401, body: Data(#"{"message":"no"}"#.utf8)),
            HTTPResponse(status: 503),
        ] {
            instance.statusFor["token-1"] = answer
            let before = transport.requests.count
            for _ in 0..<3 { engine.refused(token: "token-1") }
            await yields { self.transport.requests.count > before }
            await yields { false }
            XCTAssertEqual(transport.requests.count, before + 1)
            XCTAssertEqual(delegate.started, [])
            XCTAssertNotNil(instances.session(for: origin))
        }
        instance.statusFor["token-1"] = json(401, ["code": "unauthenticated"])
        engine.refused(token: "token-1")
        await yields { !self.delegate.started.isEmpty }
        XCTAssertEqual(delegate.started, [.picker])
        XCTAssertNil(instances.session(for: origin))
    }

    func testTheForegroundCheckEndsARefusedSessionAndKeepsOneWithoutAnswer() async throws {
        let engine = engine(.signedIn(origin: origin))
        instance.statusFor["token-1"] = json(200, ["session": ["user": ["id": "u1", "name": "Avery Q", "email": nil]]])
        await engine.checkSession()
        XCTAssertEqual(events.names(), ["hatch.host.session.changed"])
        let changed = events.sent.last?.1 as? [String: Any]
        XCTAssertEqual((changed?["user"] as? [String: Any])?["name"] as? String, "Avery Q")
        // The same user again: nothing to send.
        await engine.checkSession()
        XCTAssertEqual(events.sent.count, 1)
        // No answer keeps the session.
        let played = instance!
        transport.answer = { _ in nil }
        await engine.checkSession()
        XCTAssertEqual(delegate.started, [])
        transport.answer = { played.answer($0) }
        instance.statusFor["token-1"] = json(401, ["code": "unauthenticated"])
        await engine.checkSession()
        XCTAssertEqual(delegate.started, [.picker])
        XCTAssertTrue(instances.sessionAnswer(for: origin) is NSNull)
    }

    func testTheThemeIsTheInstancesAndTheNewestReadWins() async throws {
        let engine = engine(.signedIn(origin: origin))
        engine.start()
        let first = try await object(engine, .themeGet, nil)
        XCTAssertEqual(first["ok"] as? Bool, true)
        let vars = ((first["theme"] as? [String: Any])?["cssVars"] as? [String: Any])?["light"] as? [String: String]
        XCTAssertEqual(vars?["primary"], "#111111")
        themeAnswer = json(200, ["appearance": "dark", "key": "k2", "theme": Self.theme("#222222")])
        _ = try await engine.answer(.themeChanged, nil)
        let second = try await object(engine, .themeGet, nil)
        let next = ((second["theme"] as? [String: Any])?["cssVars"] as? [String: Any])?["light"] as? [String: String]
        XCTAssertEqual(next?["primary"], "#222222")
        XCTAssertEqual(events.names(), ["hatch.theme", "hatch.theme"])
        XCTAssertEqual(services.grounds.map(\.isDark), [false, true])
        // An answer that is no theme keeps the one shown.
        themeAnswer = json(200, ["theme": "dark"])
        _ = try await engine.answer(.themeChanged, nil)
        _ = try await engine.answer(.themeGet, nil)
        XCTAssertEqual(events.sent.count, 2)
        XCTAssertEqual(services.grounds.map(\.isDark), [false, true])
        // The picker has no instance to read a theme from.
        let picker = self.engine(.picker)
        picker.start()
        do {
            _ = try await picker.answer(.themeChanged, nil)
            XCTFail("the picker changed the theme")
        } catch {}
        let none = try await object(picker, .themeGet, nil)
        XCTAssertTrue(none["theme"] is NSNull)
    }

    /// An instance whose theme answers come when the test lets them.
    final class HeldThemes: HTTPTransport, @unchecked Sendable {
        private let lock = NSLock()
        private var held: [CheckedContinuation<HTTPResponse?, Never>] = []

        func send(_ request: HTTPRequest) async throws -> HTTPResponse {
            let answer = await withCheckedContinuation { held in lock.withLock { self.held.append(held) } }
            guard let answer else { throw URLError(.notConnectedToInternet) }
            return answer
        }

        func lines(_ request: HTTPRequest, _ line: @Sendable (String) -> Bool) async throws -> HTTPResponse {
            try await send(request)
        }

        /// Waits until `count` reads were asked for.
        func asked(_ count: Int) async {
            while lock.withLock({ held.count < count }) { await Task.yield() }
        }

        /// Answers the read asked for as number `index`, once it was.
        func answer(_ index: Int, primary: String?) async {
            await asked(index + 1)
            let read = lock.withLock { held[index] }
            read.resume(returning: primary.map { json(200, ["key": $0, "theme": PlatformEngineHostTests.theme($0)]) })
        }
    }

    /// Two theme reads under way at once: the one asked for last wins
    /// whichever ends first, for who waited on the earlier one too, and one
    /// that fails takes nothing from the other.
    func testALateThemeReadNeverAnswersWithTheOlderTheme() async throws {
        let themes = HeldThemes()
        let engine = PlatformEngineHost(
            role: .signedIn(origin: origin), instances: instances, client: InstanceClient(transport: themes),
            events: events, services: services, hostVersion: "1.0")
        func primary(_ value: Any?) -> String? {
            (((value as? [String: Any])?["theme"] as? [String: Any])?["cssVars"] as? [String: [String: String]])?["light"]?["primary"]
        }
        /// Asks for the theme, then has it change before the answer came,
        /// once the `reads` before that are with the instance: each read
        /// leaves on its own, and the newest must be the last to arrive.
        func getAcrossAChange(after reads: Int) async throws -> Task<String?, Error> {
            var asked = false
            let get = Task {
                asked = true
                return primary(try await engine.answer(.themeGet, nil))
            }
            // The engine shares this test's actor: it has the call by then.
            while !asked { await Task.yield() }
            await themes.asked(reads)
            _ = try await engine.answer(.themeChanged, nil)
            return get
        }
        engine.start()
        let first = try await getAcrossAChange(after: 1)
        await themes.answer(1, primary: "#222222")
        for _ in 0..<1000 where events.sent.isEmpty { try await Task.sleep(nanoseconds: 5_000_000) }
        await themes.answer(0, primary: "#111111")
        let newest = try await first.value
        XCTAssertEqual(newest, "#222222")
        XCTAssertEqual(events.sent.map { primary($0.1) }, ["#222222"])

        _ = try await engine.answer(.themeChanged, nil)
        let second = try await getAcrossAChange(after: 3)
        await themes.answer(3, primary: nil)
        await themes.answer(2, primary: "#333333")
        let read = try await second.value
        XCTAssertEqual(read, "#333333")
        XCTAssertEqual(events.sent.map { primary($0.1) }, ["#222222", "#333333"])
    }

    func testOpensOnlyLinksTheUiMayOpen() async throws {
        let engine = engine(.picker)
        for (url, opened) in [
            ("https://hatch.example.test/cli/authorize?user_code=AB", true), ("mailto:a@example.test", true),
            ("javascript:alert(1)", false), ("file:///etc/hosts", false), ("hatch://open", false),
        ] {
            let answer = try await object(engine, .urlOpen, ["url": url, "mode": "browser"])
            XCTAssertEqual(answer["opened"] as? Bool, opened, url)
        }
        _ = try await engine.answer(.urlOpen, ["url": "mailto:a@example.test", "mode": "inApp"])
        _ = try await engine.answer(.urlOpen, ["url": "https://example.test/", "mode": "inApp"])
        // In the app only for web pages.
        XCTAssertEqual(services.opened.suffix(2).map(\.1), [false, true])
    }

    func testPutsOnlyShortEnoughTextOnTheClipboard() async throws {
        let engine = engine(.signedIn(origin: origin))
        let edge = String(repeating: "é", count: PlatformEngineHost.mostCopied / 2)
        let answer = try await object(engine, .clipboardWrite, ["text": edge])
        XCTAssertEqual(answer["copied"] as? Bool, true)
        for refused in [["text": edge + "a"], ["text": 7], [:]] as [[String: Any]] {
            do {
                _ = try await engine.answer(.clipboardWrite, refused)
                XCTFail("took \(refused.count) fields")
            } catch is PlatformEngineHost.Refusal {}
        }
        XCTAssertEqual(services.copied, [edge])
        XCTAssertFalse(self.engine(.picker).handled.contains(.clipboardWrite))
    }

    /// The session goes with the instance's own files only.
    func testDownloadsOnlyTheInstancesFilesWithTheSession() async throws {
        let engine = engine(.signedIn(origin: origin))
        let file = "\(origin)/api/agent/attachments/at_1"
        let answer = try await object(engine, .urlOpen, ["url": file, "mode": "download"])
        XCTAssertEqual(answer["opened"] as? Bool, true)
        for other in ["\(origin)/api/auth/get-session", "https://elsewhere.example/api/agent/attachments/at_1"] {
            do {
                _ = try await engine.answer(.urlOpen, ["url": other, "mode": "download"])
                XCTFail(other)
            } catch is PlatformEngineHost.Refusal {}
        }
        XCTAssertEqual(services.downloads, [[file, origin, "token-1"]])
        services.takesDownloads = false
        let full = try await object(engine, .urlOpen, ["url": file, "mode": "download"])
        XCTAssertEqual(full["opened"] as? Bool, false)
        XCTAssertTrue(services.opened.isEmpty)
    }

    func testTheGrantIsTheBuiltInOneNarrowedForTheRole() throws {
        // The grant the app ships, as `nsh build` wrote it
        // (`clients/ios/scripts/build.sh prepare`).
        guard let shipped = try? Repo.file("clients/ios/build/PlatformUI/capabilities.json") else {
            return XCTFail("No built-in grant: run clients/ios/scripts/build.sh prepare first")
        }
        let builtIn = try Data(contentsOf: shipped)
        func read(_ text: String) throws -> [String: Any] {
            try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
        }
        let picker = try read(PlatformGrant.narrowed(builtIn, role: .picker, calls: engine(.picker).handled))
        XCTAssertEqual((picker["network"] as? [String: Any])?["hosts"] as? [String], [])
        XCTAssertNil(picker["webview"])
        // Each grant names exactly the calls the role is handled for: the
        // picker gets no signed-in call, neither role a call not served.
        let original = try read(String(decoding: builtIn, as: UTF8.self))
        let builtInCalls = try XCTUnwrap(original["host"] as? [String])
        for role in [HostContract.Role.picker, .signedIn(origin: "https://hatch.example.com")] {
            for consents in [false, true] {
                let calls = engine(role, consents: consents).handled
                let granted = try XCTUnwrap(
                    try read(PlatformGrant.narrowed(builtIn, role: role, calls: calls))["host"] as? [String])
                let handled = calls.map(\.rawValue)
                XCTAssertEqual(Set(granted), Set(handled), "\(role)")
                XCTAssertEqual(granted, builtInCalls.filter(handled.contains), "\(role)")
                XCTAssertEqual(granted.contains("hatch.host.consents.list"), consents && role != .picker)
            }
        }
        let pickerCalls = try XCTUnwrap(picker["host"] as? [String])
        XCTAssertTrue(pickerCalls.contains("hatch.host.instances.list"))
        for absent in ["hatch.host.session.signOut", "hatch.host.instances.choose", "hatch.host.theme.changed",
            "hatch.host.apps.open", "hatch.host.widgets.units", "hatch.host.camera.capture", "hatch.host.push.get"]
        {
            XCTAssertFalse(pickerCalls.contains(absent), absent)
        }
        func network(_ origin: String) throws -> [String: Any] {
            let role = HostContract.Role.signedIn(origin: origin)
            let grant = try read(PlatformGrant.narrowed(builtIn, role: role, calls: engine(role).handled))
            return try XCTUnwrap(grant["network"] as? [String: Any])
        }
        // Only the instance itself: its scheme, host and port, never the
        // whole host. The host as NSH reads requests: an `xn--` name as
        // written, an IPv6 address in brackets, no trailing dot.
        for (origin, host, scheme, port) in [
            ("http://127.0.0.1:3000", "127.0.0.1", "http", 3000),
            ("https://xn--bcher-kva.example", "xn--bcher-kva.example", "https", 443),
            ("https://hatch.example.com.", "hatch.example.com", "https", 443),
            ("https://[2001:db8::1]:8443", "[2001:db8::1]", "https", 8443),
        ] {
            let granted = try network(origin)
            XCTAssertEqual(granted["hosts"] as? [String], [], origin)
            let rules = try XCTUnwrap(granted["http"] as? [[String: Any]], origin)
            XCTAssertEqual(rules.count, 1, origin)
            XCTAssertEqual(rules.first?["host"] as? String, host, origin)
            XCTAssertEqual(rules.first?["schemes"] as? [String], [scheme], origin)
            XCTAssertEqual(rules.first?["port"] as? Int, port, origin)
        }
        let signedIn = try read(
            PlatformGrant.narrowed(
                builtIn, role: .signedIn(origin: "http://127.0.0.1:3000"), calls: engine(.signedIn(origin: origin)).handled))
        XCTAssertNotNil(signedIn["webview"])
        let calls = try XCTUnwrap(signedIn["host"] as? [String])
        XCTAssertFalse(calls.contains { HostContract.Call(rawValue: $0)?.pickerOnly == true })
        XCTAssertTrue(calls.contains("hatch.host.instances.choose"))
        XCTAssertTrue(calls.contains("hatch.host.apps.open"))
        XCTAssertTrue(calls.contains("hatch.host.widgets.units"))
        XCTAssertTrue(calls.contains("hatch.host.push.set"))
        XCTAssertFalse(calls.contains("hatch.host.camera.capture"))
        // Everything else is the built-in grant as it is.
        for key in original.keys where !["network", "webview", "host"].contains(key) {
            XCTAssertEqual(
                try JSONSerialization.data(withJSONObject: [signedIn[key]!], options: .sortedKeys),
                try JSONSerialization.data(withJSONObject: [original[key]!], options: .sortedKeys), key)
        }
        XCTAssertEqual(Set(signedIn.keys), Set(original.keys))
    }
}
