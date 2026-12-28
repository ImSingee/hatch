import Foundation
import XCTest

@testable import HatchAppCore
@testable import HatchShellCore

/// Who may have a server on this device, and what ends it: the platform's
/// grant, the user's consent, and the screen.
@MainActor
final class DeviceHttpHostTests: XCTestCase {
    /// The user, who answers when the test says so.
    @MainActor
    private final class User: NativeConsentPrompt {
        private(set) var asked: [[String]] = []
        private var answer: ((NativeConsentAnswer) -> Void)?
        /// Given at once, when set.
        var always: NativeConsentAnswer?

        nonisolated func ask(
            appName: String, capability: String, scope: [String: [String]], keep: @escaping @Sendable () -> Void
        ) async -> NativeConsentAnswer { await question(scope, keep) }

        private func question(_ scope: [String: [String]], _ keep: @escaping () -> Void) async -> NativeConsentAnswer {
            asked.append(scope["access"] ?? [])
            return await withCheckedContinuation { answered in
                answer = {
                    if $0 == .yes { keep() }
                    answered.resume(returning: $0)
                }
                if let always { say(always) }
            }
        }

        func say(_ said: NativeConsentAnswer) {
            answer?(said)
            answer = nil
        }
    }

    private let avery = DeviceAccount(origin: "https://hatch.example.test", user: "u1")
    private var directory: URL!
    private var store: NativeConsentStore!
    private var user: User!
    private var host: DeviceHttpHost!
    private var standing: NativeStanding!
    private var run: DeviceHttpRun!
    /// What the instance grants the App; an error when it does not say.
    private var grants: Result<[String]?, Error> = .success([])
    private var archived = false
    /// The instance takes the question and never answers.
    private var hangs = false
    /// How long it takes to answer, in seconds.
    private var slow = 0.0
    /// How long the app stood still, in seconds: no timer of its own noticed.
    private var away = 0.0
    private var reads = 0
    /// Hears of each look at the grant as it begins, by its number.
    private var looks: ((Int) -> Void)?
    private var readAt: [ContinuousClock.Instant] = []
    private var onScreen = true
    private var events: [(name: String, data: [String: Any])] = []
    private var listens: [Bool] = []
    private var changes = 0

    override func setUp() async throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("serving-\(UUID().uuidString)")
        try launch(granted: [])
    }

    override func tearDown() async throws {
        host.end(avery.origin)
        try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        try? FileManager.default.removeItem(at: directory)
    }

    /// The app starts, and opens the App with a grant for `access`.
    private func launch(
        granted access: [String], patience: DeviceHttp.Patience = .init(), times: DeviceHttp.Times = .init()
    ) throws {
        store = NativeConsentStore(directory: directory)
        user = User()
        host = DeviceHttpHost(
            shell: .init(
                store: { [unowned self] _ in store }, directory: { [unowned self] _ in directory },
                ask: { [unowned self] in await standing.ask($0, $1) }, changed: { [unowned self] _ in changes += 1 },
                listens: { [unowned self] in listens.append($0) }),
            networks: ServedApp.Places(), patience: patience, times: times,
            now: { [unowned self] in .now + .seconds(away) })
        standing = NativeStanding(
            capabilities: [DeviceHttp.capability],
            shell: .init(
                store: { [unowned self] _ in store },
                session: { _ in ("token-1", HostUser(id: "u1", name: "Avery", email: nil)) },
                describe: { [unowned self] _, _, _ in
                    reads += 1
                    readAt.append(.now)
                    looks?(reads)
                    if slow > 0 { try await Task.sleep(nanoseconds: UInt64(slow * 1_000_000_000)) }
                    while hangs { try await Task.sleep(nanoseconds: 10_000_000) }
                    return Self.app(try grants.get(), archived: archived)
                },
                holders: { [unowned self] in host.apps($0) },
                ending: { [unowned self] in host.ends($0, $1, granted: $3) },
                withdrawn: { [unowned self] account, appId, _ in host.withdrawn(account, appId) },
                described: { [unowned self] in host.described($0, $1) }, refused: { _, _ in }))
        grants = .success(access)
        open(granted: access)
    }

    /// `access` nil: no grant for a server.
    private static func app(_ access: [String]?, archived: Bool = false) -> AppDescription {
        let grant = access.map { NativeGrant(capability: DeviceHttp.capability, params: ["access": $0]) }
        return AppDescription(
            appId: "garden", slug: "garden", name: "Garden", runtime: "native", packageBuild: 1, deploymentId: "d1",
            rpcMethods: [:], hasData: false, archived: archived,
            nativeGrants: NativeGrants(grants: grant.map { [$0] } ?? []))
    }

    /// A new run of the App.
    private func open(granted access: [String]) {
        run?.end()
        events = []
        run = host.run(
            avery, Self.app(access), session: "s1", onScreen: { [unowned self] in onScreen },
            send: { [unowned self] in events.append(($0, $1)) })
        _ = run.gate(asking: user)
    }

    private func call(_ method: String, _ args: [String: Any] = [:]) async -> [String: Any] {
        let scope = AppScope(
            appId: "garden", deploymentId: "d1", rpcMethods: [:], hasData: false,
            nativeGrants: NativeGrants(grants: []), appName: "Garden")!
        return await run.call(method, args, scope: scope)
    }

    private func start(_ access: String = "link") async -> [String: Any] { await call("start", ["access": access]) }

    private func running() async -> Bool { await call("status")["running"] as? Bool == true }

    private func allow(_ access: DeviceHttp.Access = .link) throws {
        try store.record(appId: "garden", capability: DeviceHttp.capability, scope: access.consent)
    }

    private func allows(_ access: DeviceHttp.Access = .link) -> Bool {
        store.isConsented(appId: "garden", capability: DeviceHttp.capability, scope: access.consent)
    }

    func testAnAppAnswersTheNetworkOnceTheUserAllowedIt() async throws {
        user.always = .yes
        let state = await start()
        XCTAssertEqual(state["ok"] as? Bool, true)
        XCTAssertEqual(user.asked, [["link"]])
        XCTAssertEqual(host.sessions(avery), ["s1"])
        XCTAssertEqual(listens, [true])

        let port = UInt16(state["port"] as! Int)
        let key = try XCTUnwrap(URLComponents(string: state["link"] as! String)?.queryItems?.first?.value)
        async let received = Sender.get(port, "/water?key=\(key)", method: "POST")
        try await until("the request") { self.events.contains { $0.name == DeviceHttp.requestEvent } }
        let request = events.first { $0.name == DeviceHttp.requestEvent }!.data
        XCTAssertEqual(request["path"] as? String, "/water")
        let id = request["requestId"] as! String
        // An answer that is none: the sender hears so, and the App too.
        let bad = await call("respond", ["requestId": id, "status": 99, "headers": [:], "body": "", "encoding": "utf8"])
        XCTAssertEqual(bad["code"] as? String, "invalid_argument")
        let answer = await received
        XCTAssertEqual(answer?.status, 500)
        let late = await call("respond", ["requestId": id, "status": 200, "headers": [:], "body": "", "encoding": "utf8"])
        XCTAssertEqual(late["code"] as? String, "not_found")

        // The user ends it; the App may start it again, with the same link.
        host.stop(avery, session: "s1")
        XCTAssertEqual(host.sessions(avery), [])
        XCTAssertEqual(listens, [true, false])
        XCTAssertEqual(events.last?.name, DeviceHttp.changedEvent)
        XCTAssertEqual(events.last?.data["running"] as? Bool, false)
        let again = await start()
        XCTAssertEqual(again["link"] as? String, state["link"] as? String)
        XCTAssertEqual(user.asked.count, 1)
        let renewed = await call("renewLink")
        XCTAssertNotEqual(renewed["link"] as? String, state["link"] as? String)
    }

    func testAServerStartsOnlyInFrontOfTheUser() async throws {
        try allow()
        // As it opens: the UI shows it a moment later.
        onScreen = false
        async let opening = start()
        try await Task.sleep(nanoseconds: 120_000_000)
        onScreen = true
        let opened = await opening
        XCTAssertEqual(opened["running"] as? Bool, true)
        // One that left hears so at once.
        host.stop(avery, session: "s1")
        onScreen = false
        run.look()
        let began = ContinuousClock.now
        let left = await start()
        XCTAssertEqual(left["code"] as? String, "not_in_front")
        XCTAssertLessThan(began.duration(to: .now), .seconds(10))
        // One that is never shown waits, but not for ever.
        try launch(granted: [], patience: .init(shown: 0.1))
        let unseen = await start()
        XCTAssertEqual(unseen["code"] as? String, "not_in_front")
        // The App went while the user was asked.
        onScreen = true
        try store.revoke(appId: "garden", capability: DeviceHttp.capability)
        user.always = .unanswered
        let unanswered = await start()
        XCTAssertEqual(unanswered["code"] as? String, "not_in_front")
        XCTAssertFalse(allows())
    }

    func testNoServerStartsAgainstTheUserOrTheGrant() async throws {
        user.always = .yes
        let ungranted = await start("open")
        XCTAssertEqual(ungranted["code"] as? String, "permission_denied")
        XCTAssertEqual(user.asked, [])

        // To have a link is not to be open to everyone: that is asked for.
        open(granted: ["open"])
        grants = .success(["open"])
        _ = await start()
        user.always = .no
        let refused = await start("open")
        XCTAssertEqual(refused["code"] as? String, "not_consented")
        XCTAssertEqual(user.asked, [["link"], ["link", "open"]])
        // It goes on as it was, and this run asks no more.
        let status = await call("status")
        XCTAssertNotNil(status["link"] as? String)
        _ = await start("open")
        XCTAssertEqual(user.asked.count, 2)
        // Without a consent there is no link to renew.
        let withdrawn = await standing.withdraw(avery, appId: "garden", capability: DeviceHttp.capability)
        XCTAssertTrue(withdrawn)
        let renewed = await call("renewLink")
        XCTAssertEqual(renewed["code"] as? String, "not_consented")
    }

    func testWhatTheUserOrTheInstanceTakesBackEndsAtOnce() async throws {
        user.always = .yes
        let first = await start()
        await standing.withdraw(avery, appId: "garden", capability: DeviceHttp.capability)
        XCTAssertEqual(host.sessions(avery), [])
        let ended = await running()
        XCTAssertFalse(ended)
        // Allowed again, the links of before lead nowhere.
        let second = await start()
        XCTAssertEqual(user.asked.count, 2)
        XCTAssertNotNil(second["link"] as? String)
        XCTAssertNotEqual(second["link"] as? String, first["link"] as? String)

        // A server for everyone ends with the grant for it; the user's yes to
        // a link stays, and so does the link.
        grants = .success(["open"])
        await standing.check(avery.origin)
        let everyone = await start("open")
        XCTAssertEqual(everyone["running"] as? Bool, true)
        grants = .success([])
        await standing.check(avery.origin)
        let narrowed = await running()
        XCTAssertFalse(narrowed)
        XCTAssertTrue(allows())
        XCTAssertFalse(allows(.open))
        let linked = await start()
        XCTAssertEqual(linked["link"] as? String, second["link"] as? String)
        XCTAssertEqual(user.asked.count, 3)

        for gone in [.success(nil), .failure(PlatformError(code: "not_found", message: ""))] as [Result<[String]?, Error>] {
            grants = .success([])
            await standing.check(avery.origin)
            let started = await start()
            XCTAssertEqual(started["running"] as? Bool, true)
            grants = gone
            await standing.check(avery.origin)
            let over = await running()
            XCTAssertFalse(over)
            XCTAssertFalse(allows())
            let denied = await start()
            XCTAssertEqual(denied["code"] as? String, "permission_denied")
        }

        // The instance goes on naming the grants of an App that is archived.
        grants = .success([])
        await standing.check(avery.origin)
        archived = true
        await standing.check(avery.origin)
        let asked = user.asked.count
        let gone = await start()
        XCTAssertEqual(user.asked.count, asked)
        XCTAssertEqual(gone["code"] as? String, "permission_denied")
    }

    /// Nothing tells this app that a grant changed: it asks while there is a
    /// server, and goes on asking an instance that does not answer.
    func testAServerWaitsWhileNobodyKnowsItsGrant() async throws {
        try launch(granted: [], patience: .init(again: 0.05, first: 0.02, unconfirmed: 0.3))
        try allow()
        grants = .failure(URLError(.notConnectedToInternet))
        let state = await start()
        XCTAssertEqual(state["running"] as? Bool, true)
        XCTAssertNil(state["reason"] as? String)
        try await until("the wait") { self.events.last?.data["reason"] as? String == "unconfirmed" }
        XCTAssertEqual(host.sessions(avery), [])
        XCTAssertTrue(allows())
        // The same link, as soon as the instance says so.
        grants = .success([])
        try await until("the server") { self.host.sessions(self.avery) == ["s1"] }
        let now = await call("status")
        XCTAssertEqual(now["link"] as? String, state["link"] as? String)
        grants = .success(nil)
        try await until("the end") { self.host.sessions(self.avery) == [] }
        XCTAssertFalse(allows())
        // And without a server nothing asks.
        try await Task.sleep(nanoseconds: 100_000_000)
        let before = reads
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(reads, before)
    }

    /// Whatever the App does meanwhile, and though the request goes on.
    func testAServerWaitsForAnInstanceThatHangs() async throws {
        try launch(granted: [], patience: .init(again: 0.05, answer: 5, first: 0.02, unconfirmed: 0.3))
        try allow()
        hangs = true
        defer { hangs = false }
        let end = ContinuousClock.now + .seconds(10)
        var state = await start()
        XCTAssertEqual(state["running"] as? Bool, true)
        while state["reason"] as? String != "unconfirmed", ContinuousClock.now < end {
            try await Task.sleep(nanoseconds: 20_000_000)
            state = await start()
        }
        XCTAssertEqual(state["reason"] as? String, "unconfirmed")
        XCTAssertEqual(host.sessions(avery), [])
    }

    /// A revoke ends a server within a minute only if the time the instance
    /// takes to answer is part of it.
    func testAnInstanceThatIsSlowIsAskedNoLessOften() async throws {
        try launch(granted: [], patience: .init(again: 1.5, answer: 60))
        try allow()
        slow = 1.2
        _ = await start()
        try await until("the third look") { self.readAt.count >= 3 }
        XCTAssertLessThan(readAt[0].duration(to: readAt[2]), .seconds(4.5))

        // One that never answers is asked again.
        try launch(granted: [], patience: .init(answer: 0.1, first: 0.02))
        hangs = true
        defer { hangs = false }
        reads = 0
        _ = await start()
        try await until("another look") { self.reads > 1 }
    }

    /// The App has the link at once, though the next look was not due yet.
    func testAStartOnAnOldFailureReadsTheGrant() async throws {
        try launch(granted: [], patience: .init(again: 60, first: 60, unconfirmed: 0.2))
        try allow()
        grants = .failure(URLError(.notConnectedToInternet))
        _ = await start()
        try await until("the wait") { self.events.last?.data["reason"] as? String == "unconfirmed" }
        host.stop(avery, session: "s1")
        let offline = await start()
        XCTAssertEqual(offline["reason"] as? String, "unconfirmed")
        // The look that follows it fails too; the next is a minute away.
        try await Task.sleep(nanoseconds: 200_000_000)
        grants = .success([])
        let state = await start()
        XCTAssertNotNil(state["link"] as? String)
    }

    func testANetworkThatIsBackHasTheGrantReadAtOnce() async throws {
        try launch(granted: [], patience: .init(again: 60, first: 60, unconfirmed: 0.2))
        try allow()
        grants = .failure(URLError(.notConnectedToInternet))
        _ = await start()
        try await until("the wait") { self.events.last?.data["reason"] as? String == "unconfirmed" }
        grants = .success([])
        host.networkChanged()
        try await until("the server") { self.host.sessions(self.avery) == ["s1"] }
        // Where nothing failed, nothing is asked.
        let before = reads
        host.networkChanged()
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(reads, before)
    }

    /// Only time in which the grant was asked for says that nobody knows it.
    func testAnOldFailureKeepsNoServerWaiting() async throws {
        try launch(granted: [], patience: .init(again: 0.05, first: 0.02, unconfirmed: 2))
        try allow()
        grants = .failure(URLError(.notConnectedToInternet))
        _ = await start()
        try await until("a look at the grant") { self.reads > 1 }
        host.stop(avery, session: "s1")
        try await Task.sleep(nanoseconds: 2_200_000_000)
        grants = .success([])
        let state = await start()
        XCTAssertNotNil(state["link"] as? String)
        XCTAssertNil(state["reason"] as? String)
    }

    private var requests: Int { events.count { $0.name == DeviceHttp.requestEvent } }

    /// Asks the server that `state` tells of, with its link; a body of that
    /// many bytes is to follow.
    private func ask(_ state: [String: Any], body: Int = 0) throws -> Sender {
        let link = try XCTUnwrap(URLComponents(string: state["link"] as! String))
        let sender = Sender(UInt16(state["port"] as! Int))
        sender.send(
            """
            \(body > 0 ? "POST" : "GET") /?\(link.query!) HTTP/1.1\r
            Host: 127.0.0.1:\(link.port!)\r
            Content-Length: \(body)\r
            \r\n
            """)
        return sender
    }

    /// iOS had the app stand still, or the device slept: what the grant was
    /// before says nothing of now.
    func testARequestAfterTheAppStoodStillWaitsForTheGrant() async throws {
        try allow()
        let state = await start()
        try await until("the first look") { self.reads == 1 }
        // A moment is none.
        away += 4
        let soon = try ask(state)
        try await until("the request") { self.requests == 1 }
        XCTAssertEqual(reads, 1)

        away += 3600
        hangs = true
        let sender = try ask(state)
        try await until("a look at the grant") { self.reads == 2 }
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(requests, 1)
        hangs = false
        try await until("the request that waited") { self.requests == 2 }

        // The grant ended meanwhile.
        away += 3600
        grants = .success(nil)
        let late = try ask(state)
        let answer = await late.read()
        XCTAssertEqual(answer, Data())
        XCTAssertEqual(requests, 2)
        XCTAssertEqual(host.sessions(avery), [])
        for sender in [soon, sender] { sender.hangUp() }
    }

    /// Though nobody asks the server anything: in front again at once, or
    /// with the next step of its own time.
    func testTheGrantIsAskedForAnewOnceTheAppGoesOn() async throws {
        try allow()
        _ = await start()
        try await until("the first look") { self.reads == 1 }
        away += 3600
        run.look()
        try await until("the look in front") { self.reads == 2 }
        away += 3600
        try await until("the look after a step") { self.reads == 3 }
    }

    /// iOS lets an app stand still only once it is not in front: its server
    /// waits off screen by then, and is back before the instance has answered.
    func testAServerThatWasOffScreenLetsNobodyInBeforeTheGrantIsKnown() async throws {
        try launch(granted: [], patience: .init(unconfirmed: 6))
        try allow()
        let state = await start()
        try await until("the first look") { self.reads == 1 }
        onScreen = false
        run.look()
        try await until("the pause") { self.listens.last == false }
        // Some steps of its time.
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reads, 1)

        hangs = true
        away += 3600
        onScreen = true
        run.look()
        try await until("the server") { self.listens.last == true }
        let sender = try ask(state)
        try await until("a look at the grant") { self.reads == 2 }
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(requests, 0)
        hangs = false
        try await until("the request that waited") { self.requests == 1 }
        sender.hangUp()
    }

    /// Its sender was let in before the app stood still, and the App had not
    /// heard of it yet.
    func testARequestThatWasOnItsWayInWaitsForTheGrantAsWell() async throws {
        try allow()
        let state = await start()
        try await until("the first look") { self.reads == 1 }
        for known in [Optional([String]()), nil] {
            let sender = try ask(state, body: 5)
            sender.send("wat")
            try await Task.sleep(nanoseconds: 300_000_000)
            hangs = true
            away += 3600
            let before = (requests, reads)
            sender.send("er")
            try await until("a look at the grant") { self.reads > before.1 }
            try await Task.sleep(nanoseconds: 200_000_000)
            XCTAssertEqual(requests, before.0)
            grants = .success(known)
            hangs = false
            if known != nil {
                try await until("the request that waited") { self.requests == before.0 + 1 }
                XCTAssertEqual(events.last { $0.name == DeviceHttp.requestEvent }?.data["body"] as? String, "water")
                sender.hangUp()
            } else {
                let answer = await sender.read()
                XCTAssertEqual(answer, Data())
                XCTAssertEqual(requests, before.0)
            }
        }
    }

    /// The look that was under way as the app stood still.
    func testAnAnswerFromBeforeTheAppStoodStillLetsNobodyIn() async throws {
        try allow()
        slow = 0.6
        // The answer to the first says that the grant stands, the next not.
        looks = { [unowned self] in if $0 == 2 { grants = .success(nil) } }
        let state = await start()
        try await until("the first look") { self.reads == 1 }
        away += 3600
        try await until("the second look") { self.reads == 2 }
        let sender = try ask(state)
        let answer = await sender.read()
        XCTAssertEqual(answer, Data())
        XCTAssertEqual(requests, 0)
    }

    /// The server ended as the app stood still, and with it the look: the
    /// next server's grant is read again and again as any other's.
    func testTheGrantOfTheNextServerIsReadAsWell() async throws {
        try launch(granted: [], patience: .init(again: 0.05))
        try allow()
        hangs = true
        _ = await start()
        try await until("the first look") { self.reads == 1 }
        away += 3600
        host.stop(avery, session: "s1")
        run.look()
        hangs = false
        try await Task.sleep(nanoseconds: 100_000_000)
        let before = reads
        _ = await start()
        try await until("looks at the grant") { self.reads > before + 2 }
        grants = .success(nil)
        try await until("the end") { self.host.sessions(self.avery) == [] }
    }

    /// Nor does the one that a `start` waited for, for a server whose grant
    /// nobody knew.
    func testAnAnswerFromBeforeTheAppStoodStillConfirmsNoServer() async throws {
        try launch(granted: [], patience: .init(again: 60, first: 60, unconfirmed: 0.2))
        try allow()
        grants = .failure(URLError(.notConnectedToInternet))
        _ = await start()
        try await until("the wait") { self.events.last?.data["reason"] as? String == "unconfirmed" }
        grants = .success([])
        slow = 0.6
        let before = reads
        async let started = start()
        try await until("its look at the grant") { self.reads == before + 1 }
        slow = 60
        away += 3600
        let state = await started
        XCTAssertEqual(reads, before + 2)
        XCTAssertEqual(state["reason"] as? String, "unconfirmed")
        XCTAssertEqual(host.sessions(avery), [])
    }

    /// What the instance said elsewhere, as an App opens or for the check of
    /// all consents, may have been asked for before as well.
    func testOnlyALookOfItsOwnSaysThatTheGrantStillStands() async throws {
        try allow()
        let state = await start()
        try await until("the first look") { self.reads == 1 }
        hangs = true
        defer { hangs = false }
        away += 3600
        host.described(avery, Self.app([]))
        let sender = try ask(state)
        try await until("a look at the grant") { self.reads == 2 }
        host.described(avery, Self.app([]))
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(requests, 0)
        sender.hangUp()
    }

    /// Without an answer in time the sender is not kept.
    func testARequestWaitsForTheGrantOnlySoLong() async throws {
        var times = DeviceHttp.Times()
        times.idle = 0.3
        try launch(granted: [], times: times)
        try allow()
        let state = await start()
        try await until("the first look") { self.reads == 1 }
        hangs = true
        defer { hangs = false }
        away += 3600
        let sender = try ask(state)
        let answer = await sender.read()
        XCTAssertEqual(answer, Data())
        XCTAssertEqual(requests, 0)
        // The server goes on: the grant may stand.
        XCTAssertEqual(host.sessions(avery), ["s1"])
    }

    func testAQuestionEndsWithWhatItAsksFor() async throws {
        // The grant ended, and is back by the time the user says yes.
        async let first = start()
        try await until("the question") { self.user.asked.count == 1 }
        grants = .success(nil)
        await standing.check(avery.origin)
        XCTAssertFalse(run.questionStands)
        grants = .success([])
        await standing.check(avery.origin)
        user.say(.yes)
        let denied = await first
        XCTAssertEqual(denied["code"] as? String, "permission_denied")
        XCTAssertFalse(allows())
        // Another capability's question in this run is none of its business.
        XCTAssertTrue(run.questionStands)

        // The user took back what the question adds to.
        grants = .success(["open"])
        await standing.check(avery.origin)
        try allow()
        async let second = start("open")
        try await until("the second question") { self.user.asked.count == 2 }
        XCTAssertTrue(run.questionStands)
        await standing.withdraw(avery, appId: "garden", capability: DeviceHttp.capability)
        user.say(.yes)
        let refused = await second
        XCTAssertEqual(refused["code"] as? String, "not_consented")
        XCTAssertFalse(allows())

        // A narrower grant ends only the question for more.
        async let third = start()
        try await until("the third question") { self.user.asked.count == 3 }
        grants = .success([])
        await standing.check(avery.origin)
        user.say(.yes)
        let started = await third
        XCTAssertEqual(started["running"] as? Bool, true)
    }

    func testWhatIsTakenBackIsOverThoughTheDiskRefuses() async throws {
        user.always = .yes
        let first = await start()
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: directory.path)
        let written = await standing.withdraw(avery, appId: "garden", capability: DeviceHttp.capability)
        XCTAssertFalse(written)
        XCTAssertEqual(host.sessions(avery), [])
        // It stays in the list, where the user can try again.
        XCTAssertEqual(try standing.consents(avery).map(\.appId), ["garden"])
        // That the App still has its grant gives nothing back.
        await standing.check(avery.origin)
        let refused = await start()
        XCTAssertEqual(refused["code"] as? String, "not_consented")
        XCTAssertEqual(user.asked.count, 1)
        // The disk is back: the user is asked, and the old link is none.
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        await standing.check(avery.origin)
        XCTAssertFalse(allows())
        let second = await start()
        XCTAssertEqual(user.asked.count, 2)
        XCTAssertNotEqual(second["link"] as? String, first["link"] as? String)

        // The app stopped before the key was deleted.
        try store.revoke(appId: "garden", capability: DeviceHttp.capability)
        host.end(avery.origin)
        try launch(granted: [])
        user.always = .yes
        let third = await start()
        XCTAssertEqual(third["running"] as? Bool, true)
        XCTAssertNotEqual(third["link"] as? String, second["link"] as? String)

        // Nor does a grant that was narrower for a while.
        grants = .success(["open"])
        await standing.check(avery.origin)
        _ = await start("open")
        XCTAssertTrue(allows(.open))
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: directory.path)
        for access in [[], ["open"]] {
            grants = .success(access)
            await standing.check(avery.origin)
        }
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        let asked = user.asked.count
        _ = await start("open")
        XCTAssertEqual(user.asked.count, asked + 1)
    }

    /// The session expired, and the same user signs in again.
    func testWhatTheDiskRefusedToEndStaysOverInTheNextSession() async throws {
        user.always = .yes
        let first = await start()
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: directory.path)
        await standing.withdraw(avery, appId: "garden", capability: DeviceHttp.capability)
        host.end(avery.origin)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        XCTAssertTrue(allows())
        open(granted: [])
        let second = await start()
        XCTAssertEqual(user.asked.count, 2)
        XCTAssertNotNil(second["link"] as? String)
        XCTAssertNotEqual(second["link"] as? String, first["link"] as? String)

        // After a sign-out nothing is left of it.
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: directory.path)
        await standing.withdraw(avery, appId: "garden", capability: DeviceHttp.capability)
        host.end(avery.origin)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        host.deleted(avery.origin)
        try allow()
        open(granted: [])
        let third = await start()
        XCTAssertEqual(third["running"] as? Bool, true)
        XCTAssertEqual(user.asked.count, 2)
    }

    /// As the kernel describes them on a phone and in its Simulator.
    func testAServerIsReachedOverWiFiAndEthernetOnly() {
        let up = IFF_UP | IFF_RUNNING
        func isNearby(_ flags: Int32, _ type: Int32, _ address: DeviceHttpIP = .init(10, 0, 0, 7)) -> Bool {
            DeviceHttpInterface(
                flags: UInt32(flags), type: UInt8(type), place: .init(address: address, mask: .init(255, 255, 255, 0))
            ).isNearby
        }
        XCTAssertTrue(isNearby(up | IFF_BROADCAST, IFT_ETHER), "Wi-Fi")
        XCTAssertFalse(isNearby(IFF_UP | IFF_BROADCAST, IFT_ETHER), "Wi-Fi that is off")
        XCTAssertFalse(isNearby(up | IFF_BROADCAST, IFT_ETHER, .init(169, 254, 3, 4)), "a cable to a computer")
        XCTAssertFalse(isNearby(up | IFF_POINTOPOINT, IFT_OTHER), "a VPN")
        XCTAssertFalse(isNearby(up | IFF_POINTOPOINT | IFF_BROADCAST, IFT_ETHER), "a VPN that says Ethernet")
        XCTAssertFalse(isNearby(up | IFF_POINTOPOINT, IFT_CELLULAR), "a phone line")
        XCTAssertFalse(isNearby(up | IFF_BROADCAST, IFT_BRIDGE), "its own hotspot")
        XCTAssertFalse(isNearby(up | IFF_LOOPBACK, IFT_LOOP, .localhost), "itself")
    }

    func testTheQuestionNamesTheAppInOnePlainLine() {
        XCTAssertEqual(AppName.plain("  Garden\n\u{202E}desk\u{7} "), "Garden desk")
        for nothing in ["\u{200F}\u{2066}", "\u{200B}", " \u{2060}\u{3164} ", "\u{200D}\u{FE0F}"] {
            XCTAssertEqual(AppName.plain(nothing), "")
        }
        // What joins letters and pictures stays.
        XCTAssertEqual(AppName.plain("می\u{200C}خواهم 👩\u{200D}🌾❤\u{FE0F}"), "می\u{200C}خواهم 👩\u{200D}🌾❤\u{FE0F}")
        XCTAssertEqual(AppName.plain(String(repeating: "花", count: 41)), String(repeating: "花", count: 40) + "…")
    }

    func testAServerEndsWithItsSession() async throws {
        user.always = .yes
        let state = await start()
        // Reloaded: the next run starts its own.
        open(granted: [])
        XCTAssertEqual(host.sessions(avery), [])
        let status = await running()
        XCTAssertFalse(status)
        let again = await start()
        XCTAssertEqual(again["link"] as? String, state["link"] as? String)
        XCTAssertEqual(host.apps(avery), ["garden"])
        // Signed out: nothing is written where the account's data was.
        try FileManager.default.removeItem(at: directory)
        host.end(avery.origin)
        XCTAssertEqual(listens.last, false)
        let over = await start()
        XCTAssertEqual(over["code"] as? String, "unavailable")
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
    }
}
