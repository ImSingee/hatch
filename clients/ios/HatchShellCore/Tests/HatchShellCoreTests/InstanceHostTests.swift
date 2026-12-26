import Foundation
import HatchAppCore
import XCTest

@testable import HatchShellCore

/// The picker's calls against a played instance: which addresses are
/// instances, every way a sign-in ends, and what a session leaves behind.
@MainActor
final class InstanceHostTests: XCTestCase {
    nonisolated static let origin = "https://hatch.example.test"

    /// A Hatch instance: anonymous GetStatus refused, a device login that
    /// `polls` answers in turn, and no platform UI package of its own unless
    /// `uiMajor` names its host contract.
    final class Instance: @unchecked Sendable {
        var polls: [HTTPResponse] = []
        var uiMajor: Int?
        var verificationUrl = "\(InstanceHostTests.origin)/cli/authorize?user_code=ABCD-EFGH"
        var revoked: [String] = []
        /// Called when a session is to be revoked, off the main thread.
        var onRevoke: (() -> Void)?
        var statusFor: [String: HTTPResponse] = [:]
        /// Called when an address is checked (an anonymous GetStatus).
        var checked: (@Sendable () -> Void)?

        func answer(_ request: HTTPRequest) -> HTTPResponse? {
            let auth = request.headers["authorization"]
            switch request.url.path {
            case "/api/rpc/hatch.platform.v1.AuthService/GetStatus":
                guard let auth else {
                    checked?()
                    return json(401, ["code": "unauthenticated", "message": "Sign in"])
                }
                let token = String(auth.dropFirst("Bearer ".count))
                return statusFor[token]
                    ?? json(200, ["session": ["user": ["id": "u1", "name": "Avery", "email": "avery@example.test"]]])
            case "/api/auth/device/code":
                return json(
                    200,
                    [
                        "device_code": "dev-code", "user_code": "ABCD-EFGH", "verification_uri_complete": verificationUrl,
                        "expires_in": 600, "interval": 5,
                    ])
            case "/api/auth/device/token":
                return polls.isEmpty ? json(400, ["error": "authorization_pending"]) : polls.removeFirst()
            case "/api/rpc/hatch.platform.v1.ServerService/GetPlatformUiPackage":
                guard let uiMajor else { return json(404, ["code": "unimplemented", "message": "no"]) }
                let description: [String: Any] = [
                    "package": [
                        "nshAppId": "dev.hatch.app.platform-ui", "version": "0.1.0+hostapi.\(uiMajor).0.abc",
                        "build": 3, "hostApi": ["major": uiMajor, "minor": 0], "sha256": "00", "size": 1,
                    ]
                ]
                return HTTPResponse(
                    status: 200,
                    body: envelope(try! JSONSerialization.data(withJSONObject: description))
                        + Data([2, 0, 0, 0, 2]) + Data("{}".utf8))
            case "/api/auth/sign-out":
                revoked.append(String((auth ?? "").dropFirst("Bearer ".count)))
                onRevoke?()
                return json(200, ["success": true])
            default:
                return json(404, [:])
            }
        }
    }

    var instance: Instance!
    var transport: FakeTransport!
    var storage: MemoryStorage!
    var clock: VirtualClock!
    var delegate: RecordingDelegate!

    func host(allowLoopbackHTTP: Bool = false) -> InstanceHost {
        let host = InstanceHost(
            storage: storage, client: InstanceClient(transport: transport), clock: clock,
            allowLoopbackHTTP: allowLoopbackHTTP)
        host.delegate = delegate
        return host
    }

    override func setUp() async throws {
        instance = Instance()
        let played = instance!
        transport = FakeTransport { played.answer($0) }
        storage = MemoryStorage()
        clock = VirtualClock()
        delegate = RecordingDelegate()
    }

    private func error(_ answer: [String: Any]) -> String? {
        (answer["error"] as? [String: Any])?["code"] as? String
    }

    /// Runs a sign-in to its end: the outcome the picker hears.
    private func signIn(_ host: InstanceHost, to origin: String = InstanceHostTests.origin) async throws
        -> (attempt: [String: Any], outcome: String)
    {
        let ended = expectation(description: "signIn.ended")
        delegate.onEnded = { ended.fulfill() }
        let attempt = await host.beginSignIn(origin)
        XCTAssertNil(error(attempt), "\(attempt)")
        await fulfillment(of: [ended], timeout: 5)
        delegate.onEnded = nil
        return (attempt, delegate.ended.last!.1)
    }

    func testCarriesInstancesOverSignedOutAfterItsOwn() async throws {
        let first = host()
        _ = await first.add(Self.origin)
        XCTAssertTrue(
            first.carryOver([Self.origin, "https://old.example.test", "http://127.0.0.1:3000", "https://old.example.test/x"]))
        // Kept for the next launch, with nobody signed in.
        let next = host()
        XCTAssertEqual(next.origins, [Self.origin, "https://old.example.test"])
        let carried = try XCTUnwrap((next.list()["instances"] as? [[String: Any]])?.last)
        XCTAssertTrue(carried["user"] is NSNull)
        XCTAssertEqual(carried["expired"] as? Bool, false)
        guard case .picker = next.launchRole else { return XCTFail("a session came along") }
    }

    func testAddsOnlyAnAddressWhoseAnonymousStatusIsRefused() async throws {
        let host = host()
        // Not an instance address, or plain HTTP where the token would cross
        // a network.
        for typed in ["https://hatch.example.test/app", "http://hatch.example.test", "ftp://x.test"] {
            let answer = await host.add(typed)
            XCTAssertEqual(error(answer), "invalid_origin", typed)
        }
        // Loopback HTTP only in development builds.
        let loopback = await host.add("http://localhost:3000")
        XCTAssertEqual(error(loopback), "invalid_origin")
        let added = await host.add("https://Hatch.Example.test:443/")
        XCTAssertEqual((added["instance"] as? [String: Any])?["origin"] as? String, Self.origin)
        XCTAssertEqual(transport.paths(), ["/api/rpc/hatch.platform.v1.AuthService/GetStatus"])
        XCTAssertNil(transport.requests[0].headers["authorization"])
        // Saved already: answered unchecked.
        _ = await host.add(Self.origin)
        XCTAssertEqual(transport.requests.count, 1)

        let probes: [(HTTPResponse?, String)] = [
            (json(200, ["session": NSNull()]), "not_hatch"),
            // A redirect is an answer the host cannot use: never followed.
            (HTTPResponse(status: 302, headers: ["location": "https://elsewhere.test/"]), "not_hatch"),
            (json(401, ["code": "permission_denied"]), "not_hatch"),
            (nil, "unreachable"),
        ]
        for (probe, code) in probes {
            transport.answer = { _ in probe }
            let added = await host.add("https://other.example.test")
            XCTAssertEqual(error(added), code)
        }
        XCTAssertEqual((host.list()["instances"] as? [Any])?.count, 1)
        let lan = await self.host(allowLoopbackHTTP: true).add("http://192.168.1.2:3000")
        XCTAssertEqual(error(lan), "invalid_origin")
    }

    func testABuildWithoutPlainHTTPDropsTheHTTPInstanceAnotherSaved() async throws {
        let development = host(allowLoopbackHTTP: true)
        transport.answer = { _ in json(401, ["code": "unauthenticated"]) }
        _ = await development.add("http://localhost:3000")
        storage.tokens["http://localhost:3000"] = "token-dev"
        XCTAssertEqual((development.list()["instances"] as? [Any])?.count, 1)
        let release = host()
        XCTAssertEqual((release.list()["instances"] as? [Any])?.count, 0)
        XCTAssertEqual(release.launchRole, .picker)
    }

    func testSignsInOnApprovalAndStartsTheInstance() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = [
            json(400, ["error": "authorization_pending"]),
            json(400, ["error": "slow_down"]),
            json(503, [:]),
            json(200, ["access_token": "token-1"]),
        ]
        let (attempt, outcome) = try await signIn(host)
        XCTAssertEqual(outcome, "signed_in")
        XCTAssertEqual(attempt["verificationUrl"] as? String, instance.verificationUrl)
        XCTAssertEqual(attempt["userCode"] as? String, "ABCD-EFGH")
        let expiresAt = try XCTUnwrap(attempt["expiresAt"] as? Int64)
        XCTAssertEqual(expiresAt, Int64(1_800_000_000_000 + 600_000))
        // 5 seconds, then 5 more after slow_down; a 5xx is asked again.
        XCTAssertEqual(clock.waits, [5, 5, 10, 10])
        let code = transport.requests.first { $0.url.path == "/api/auth/device/code" }!
        XCTAssertEqual(body(code)["client_id"] as? String, "hatch-mobile")
        XCTAssertEqual(storage.tokens[Self.origin], "token-1")
        XCTAssertEqual(delegate.started, [.signedIn(origin: Self.origin)])
        XCTAssertEqual(host.launchRole, .signedIn(origin: Self.origin))
        let session = host.sessionAnswer(for: Self.origin) as! [String: Any]
        XCTAssertEqual(session["token"] as? String, "token-1")
        XCTAssertEqual((session["user"] as? [String: Any])?["email"] as? String, "avery@example.test")
        // The list shows who is signed in, never a token.
        let listed = (host.list()["instances"] as! [[String: Any]])[0]
        XCTAssertEqual((listed["user"] as? [String: Any])?["name"] as? String, "Avery")
        XCTAssertNil(listed["token"])
        XCTAssertEqual(host.list()["current"] as? String, Self.origin)

        // Signing in again replaces the session and revokes the old one; its
        // push key goes before the new session's engine starts.
        XCTAssertFalse(delegate.log.contains("replaced \(Self.origin)"))
        delegate.log = []
        instance.polls = [json(200, ["access_token": "token-2"])]
        _ = try await signIn(host)
        await host.settled()
        XCTAssertEqual(storage.tokens[Self.origin], "token-2")
        XCTAssertEqual(instance.revoked, ["token-1"])
        XCTAssertEqual(delegate.log.first, "replaced \(Self.origin)")
        XCTAssertTrue(delegate.log.contains("start \(HostContract.Role.signedIn(origin: Self.origin))"))
    }

    func testAnInstanceThatCouldNotStartIsNoLongerTheCurrentOne() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = [json(200, ["access_token": "token-1"])]
        _ = try await signIn(host)
        XCTAssertEqual(host.launchRole, .signedIn(origin: Self.origin))
        host.couldNotStart(Self.origin)
        XCTAssertTrue(host.list()["current"] is NSNull)
        XCTAssertEqual(host.launchRole, .picker)
        // Still signed in, and so after a relaunch.
        XCTAssertNotNil(host.session(for: Self.origin))
        let relaunched = self.host()
        XCTAssertEqual(relaunched.launchRole, .picker)
        XCTAssertNotNil(relaunched.session(for: Self.origin))
    }

    func testRefusesASignInPageThatIsNotTheInstancesOwn() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        for page in [
            "\(Self.origin)/cli/authorize?user_code=OTHER",
            "https://elsewhere.example.test/login?user_code=ABCD-EFGH",
            "\(Self.origin)/cli/authorize?user_code=ABCD-EFGH&next=x",
            "\(Self.origin)/login?user_code=ABCD-EFGH",
            "\(Self.origin)/cli/authorize?user_code=ABCD-EFGH#x",
            "https://user@hatch.example.test/cli/authorize?user_code=ABCD-EFGH",
        ] {
            instance.verificationUrl = page
            let answer = await host.beginSignIn(Self.origin)
            XCTAssertEqual(error(answer), "refused", page)
        }
        // Its sign-in page on another address: named so, for the UI to
        // offer adding the instance by that address. Never opened.
        for page in [
            "https://elsewhere.example.test/cli/authorize?user_code=ABCD-EFGH",
            "https://elsewhere.example.test/cli/authorize?user_code=OTHER",
        ] {
            instance.verificationUrl = page
            let answer = await host.beginSignIn(Self.origin)
            XCTAssertEqual(error(answer), "other_origin", page)
            XCTAssertNil(answer["verificationUrl"])
        }
        XCTAssertFalse(transport.paths().contains("/api/auth/device/token"))
        let unsaved = await host.beginSignIn("https://unsaved.example.test")
        XCTAssertEqual(error(unsaved), "not_found")
        transport.answer = { _ in nil }
        let offline = await host.beginSignIn(Self.origin)
        XCTAssertEqual(error(offline), "unreachable")
    }

    /// An instance in trouble (its database is away, say) is not taken for
    /// one too old to know the app: only its own refusal is `refused`.
    func testTellsAnInstanceInTroubleFromOneThatRefuses() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        for (status, expected) in [
            (400, "refused"), (404, "refused"),
            (429, "unavailable"), (500, "unavailable"), (503, "unavailable"),
        ] {
            transport.answer = { _ in json(status, [:]) }
            let answer = await host.beginSignIn(Self.origin)
            XCTAssertEqual(error(answer), expected, "HTTP \(status)")
        }
    }

    func testEndsASignInTheWayTheInstanceSays() async throws {
        let cases: [(HTTPResponse, String)] = [
            (json(400, ["error": "access_denied"]), "denied"),
            (json(400, ["error": "expired_token"]), "expired"),
            (json(400, ["error": "invalid_grant"]), "failed"),
            (json(200, ["access_token": "has space"]), "failed"),
            // A token outside an answer that grants it.
            (json(400, ["access_token": "token-unearned"]), "failed"),
        ]
        for (poll, outcome) in cases {
            let host = host()
            _ = await host.add(Self.origin)
            instance.polls = [poll]
            let (_, ended) = try await signIn(host)
            XCTAssertEqual(ended, outcome)
            XCTAssertNil(storage.tokens[Self.origin])
        }
        // Never approved: it ends at its expiry.
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = []
        let (_, ended) = try await signIn(host)
        XCTAssertEqual(ended, "expired")
        XCTAssertTrue(delegate.started.isEmpty)
    }

    func testRevokesASessionApprovedForAnotherHostContractOrAfterACancel() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.uiMajor = 2
        instance.polls = [json(200, ["access_token": "token-new"])]
        var (_, outcome) = try await signIn(host)
        XCTAssertEqual(outcome, "too_new")
        instance.uiMajor = 0
        instance.polls = [json(200, ["access_token": "token-old"])]
        (_, outcome) = try await signIn(host)
        XCTAssertEqual(outcome, "too_old")
        XCTAssertEqual(instance.revoked, ["token-new", "token-old"])
        XCTAssertNil(storage.tokens[Self.origin])

        // Cancelled while the instance approves: the token is revoked, never
        // saved, and nothing more is said about the attempt.
        instance.uiMajor = 1
        let attempt = await host.beginSignIn(Self.origin)
        let id = try XCTUnwrap(attempt["attemptId"] as? String)
        instance.polls = [json(200, ["access_token": "token-late"])]
        host.cancelSignIn(id)
        await host.settled()
        XCTAssertNil(storage.tokens[Self.origin])
        XCTAssertEqual(delegate.ended.count, 2)
        XCTAssertTrue(delegate.started.isEmpty)

        // A Keychain that cannot keep the token: the session is given back
        // and no signed-in engine starts without it.
        storage.tokens[Self.origin] = "token-kept"
        storage.refusesTokens = true
        instance.polls = [json(200, ["access_token": "token-unkept"])]
        (_, outcome) = try await signIn(host)
        XCTAssertEqual(outcome, "failed")
        // Both the new session and the one the failed write dropped.
        XCTAssertEqual(instance.revoked.suffix(2), ["token-unkept", "token-kept"])
        // The app forgets what the user of the dropped session chose.
        XCTAssertTrue(delegate.log.contains("replaced \(Self.origin)"))
        XCTAssertFalse(host.anySignedIn)
        XCTAssertTrue(delegate.started.isEmpty)
        XCTAssertEqual(host.launchRole, .picker)
    }

    /// What the last user chose goes with the session at once, whatever
    /// becomes of the sign-in that dropped it.
    func testSaysThatASessionIsGoneThoughTheSignInThatDroppedItIsCancelled() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = [json(200, ["access_token": "token-1"])]
        _ = try await signIn(host)
        storage.refusesTokens = true
        let delegate = try XCTUnwrap(delegate)
        let replaced = "replaced \(Self.origin)"
        delegate.log = []
        var saidByThen: [Bool] = []
        instance.onRevoke = {
            DispatchQueue.main.sync {
                MainActor.assumeIsolated {
                    saidByThen.append(delegate.log.contains(replaced))
                    host.cancelSignIn()
                }
            }
        }
        instance.polls = [json(200, ["access_token": "token-2"])]
        _ = await host.beginSignIn(Self.origin)
        await host.settled()
        XCTAssertEqual(delegate.ended.count, 1, "the cancelled sign-in ends without a word")
        XCTAssertEqual(instance.revoked, ["token-2", "token-1"])
        XCTAssertEqual(saidByThen, [true, true])
        XCTAssertFalse(host.anySignedIn)
    }

    /// What the last user chose is kept while someone is signed in.
    func testKnowsWhetherAnySavedInstanceIsSignedIn() async throws {
        let host = host()
        let other = "https://other.example.test"
        XCTAssertFalse(host.anySignedIn)
        for (origin, token) in [(Self.origin, "token-1"), (other, "token-2")] {
            _ = await host.add(origin)
            instance.polls = [json(200, ["access_token": token])]
            instance.verificationUrl = "\(origin)/cli/authorize?user_code=ABCD-EFGH"
            _ = try await signIn(host, to: origin)
        }
        XCTAssertTrue(host.expire(origin: other, token: "token-2"))
        XCTAssertTrue(host.anySignedIn)
        await host.signOut(origin: Self.origin)
        XCTAssertFalse(host.anySignedIn)
    }

    /// An App a widget's tap runs without a window may be refused by its own
    /// backend: only the instance's word counts, and only of this session.
    func testOnlyTheInstanceConfirmsARefusal() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = [json(200, ["access_token": "token-1"])]
        _ = try await signIn(host)
        var confirmed = await host.confirmsRefusal(origin: Self.origin, token: "token-1")
        XCTAssertFalse(confirmed)
        instance.statusFor["token-1"] = HTTPResponse(status: 401, body: Data("<html>Sign in to the proxy</html>".utf8))
        confirmed = await host.confirmsRefusal(origin: Self.origin, token: "token-1")
        XCTAssertFalse(confirmed)
        for token in ["token-0", "token-1"] { instance.statusFor[token] = json(401, ["code": "unauthenticated"]) }
        confirmed = await host.confirmsRefusal(origin: Self.origin, token: "token-0")
        XCTAssertFalse(confirmed)
        confirmed = await host.confirmsRefusal(origin: Self.origin, token: "token-1")
        XCTAssertTrue(confirmed)
        XCTAssertNotNil(host.session(for: Self.origin))
    }

    func testASessionTheInstanceRefusedSendsThePickerAndRemovalSignsOut() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = [json(200, ["access_token": "token-1"])]
        _ = try await signIn(host)
        // A refusal of another token says nothing about this session.
        XCTAssertFalse(host.expire(origin: Self.origin, token: "token-0"))
        XCTAssertTrue(delegate.expired.isEmpty)
        XCTAssertTrue(host.expire(origin: Self.origin, token: "token-1"))
        // Its push key goes with it.
        XCTAssertEqual(delegate.expired, [Self.origin])
        XCTAssertEqual(host.launchRole, .picker)
        XCTAssertEqual(storage.tokens[Self.origin], nil)
        let listed = (host.list()["instances"] as! [[String: Any]])[0]
        XCTAssertEqual(listed["expired"] as? Bool, true)
        XCTAssertTrue(listed["user"] is NSNull)
        XCTAssertEqual(error(host.select(Self.origin)), "signed_out")

        instance.polls = [json(200, ["access_token": "token-2"])]
        _ = try await signIn(host)
        let removed = await host.remove(Self.origin)
        XCTAssertEqual(removed["removed"] as? Bool, true)
        XCTAssertEqual(delegate.signedOut, [Self.origin])
        XCTAssertEqual(instance.revoked.last, "token-2")
        XCTAssertEqual(delegate.removed, [Self.origin])
        XCTAssertNil(storage.tokens[Self.origin])
        XCTAssertEqual(host.list()["current"] as? NSNull, NSNull())
        let again2 = await host.remove(Self.origin)
        XCTAssertEqual(again2["removed"] as? Bool, false)

        // What it saved comes back on the next launch, and nothing it dropped.
        let again = self.host()
        XCTAssertEqual((again.list()["instances"] as? [Any])?.count, 0)
    }

    func testASignOutLeavesNoSessionThatLandedWhileItWaited() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = [json(200, ["access_token": "token-1"])]
        _ = try await signIn(host)
        // A sign-in to the same instance under way, and a sign-out held at
        // its push step.
        let attempt = await host.beginSignIn(Self.origin)
        XCTAssertNil(error(attempt))
        let gate = Gate()
        delegate.signingOut = gate
        let signingOut = Task { await host.signOut(origin: Self.origin) }
        await gate.waiting()
        // The sign-in's approval arrives now, and a session lands meanwhile.
        instance.polls = [json(200, ["access_token": "token-2"])]
        storage.tokens[Self.origin] = "token-late"
        gate.open()
        await signingOut.value
        await host.settled()
        XCTAssertNil(storage.tokens[Self.origin])
        XCTAssertEqual(Set(instance.revoked), ["token-1", "token-late"])
        XCTAssertFalse(delegate.ended.contains { $0.1 == "signed_in" && $0.0 == attempt["attemptId"] as? String })
        let listed = (host.list()["instances"] as! [[String: Any]])[0]
        XCTAssertTrue(listed["user"] is NSNull)
        XCTAssertNil(host.session(for: Self.origin))
    }

    /// A sign-out whose start cannot be saved leaves what Apps saved where it
    /// is (an app stopped then would come back signed in without it), and
    /// still revokes and forgets the session.
    func testASignOutWhoseStartCannotBeSavedMovesNothingAside() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = [json(200, ["access_token": "token-1"])]
        _ = try await signIn(host)
        storage.refusesRecords = true
        var moved: Bool?
        await host.signOut(origin: Self.origin) { moved = $0 }
        XCTAssertEqual(moved, false)
        XCTAssertEqual(instance.revoked, ["token-1"])
        XCTAssertNil(storage.tokens[Self.origin])
        XCTAssertNil(host.session(for: Self.origin))
    }

    /// A sign-in that waited for a sign-out never takes over from one the
    /// user started after it.
    func testASignInThatWaitedForASignOutLeavesANewerOne() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = [json(200, ["access_token": "token-1"])]
        _ = try await signIn(host)
        let other = "https://other.example.test"
        _ = await host.add(other)
        let gate = Gate()
        delegate.signingOut = gate
        let signingOut = Task { await host.signOut(origin: Self.origin) }
        await gate.waiting()
        let olderWaits = expectation(description: "the older sign-in waits")
        host.waitsForSignOut = { olderWaits.fulfill() }
        let older = Task { await host.beginSignIn(Self.origin) }
        await fulfillment(of: [olderWaits], timeout: 5)
        instance.verificationUrl = "\(other)/cli/authorize?user_code=ABCD-EFGH"
        let newer = await host.beginSignIn(other)
        let newerId = try XCTUnwrap(newer["attemptId"] as? String, "\(newer)")
        gate.open()
        await signingOut.value
        let olderAnswer = await older.value
        XCTAssertEqual(error(olderAnswer), "cancelled")
        // The newer one still signs in.
        let ended = expectation(description: "newer ended")
        delegate.onEnded = { ended.fulfill() }
        instance.polls = [json(200, ["access_token": "token-2"])]
        await fulfillment(of: [ended], timeout: 5)
        XCTAssertEqual(delegate.ended.last?.0, newerId)
        XCTAssertEqual(delegate.ended.last?.1, "signed_in")
    }

    /// A sign-in that waited for a sign-out does not begin once the picker
    /// that asked for it has stopped.
    func testASignInThatWaitedForASignOutDoesNotOutliveThePicker() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = [json(200, ["access_token": "token-1"])]
        _ = try await signIn(host)
        let gate = Gate()
        delegate.signingOut = gate
        let signingOut = Task { await host.signOut(origin: Self.origin) }
        await gate.waiting()
        let waits = expectation(description: "the sign-in waits")
        host.waitsForSignOut = { waits.fulfill() }
        let waiting = Task { await host.beginSignIn(Self.origin) }
        await fulfillment(of: [waits], timeout: 5)
        host.cancelSignIn()
        gate.open()
        await signingOut.value
        let answer = await waiting.value
        XCTAssertEqual(error(answer), "cancelled")
        await host.settled()
        XCTAssertNil(host.session(for: Self.origin))
    }

    /// The start of a sign-out is saved before anything is cleaned up: an
    /// app stopped on the way comes back with the instance signed out, never
    /// signed in with its Apps' data moved aside, and its launch ends the
    /// sign-out.
    func testASignOutTheAppStoppedInEndsAtTheNextLaunch() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = [json(200, ["access_token": "token-1"])]
        _ = try await signIn(host)
        XCTAssertEqual(host.launchRole, .signedIn(origin: Self.origin))
        // Stopped after the clean-up, at its push step.
        let gate = Gate()
        delegate.signingOut = gate
        var moved: Bool?
        let stopped = Task { await host.signOut(origin: Self.origin) { moved = $0 } }
        await gate.waiting()
        XCTAssertEqual(moved, true)
        // The next launch reads what was saved.
        delegate.signingOut = nil
        let relaunched = self.host()
        XCTAssertEqual(relaunched.interruptedSignOuts, [Self.origin])
        XCTAssertNil(relaunched.session(for: Self.origin))
        XCTAssertEqual(relaunched.launchRole, .picker)
        let listed = (relaunched.list()["instances"] as! [[String: Any]])[0]
        XCTAssertTrue(listed["user"] is NSNull)
        await relaunched.signOut(origin: Self.origin)
        XCTAssertEqual(relaunched.interruptedSignOuts, [])
        XCTAssertEqual(instance.revoked, ["token-1"])
        XCTAssertNil(storage.tokens[Self.origin])
        XCTAssertEqual(delegate.signOutsEnded, [Self.origin])
        XCTAssertEqual(self.host().interruptedSignOuts, [])
        // What the sign-out could not delete is still nobody's.
        XCTAssertEqual(self.host().signedOutOrigins, [Self.origin])
        gate.open()
        await stopped.value
    }

    /// A sign-in over a sign-out the app stopped in ends that sign-out: the
    /// new session is the instance's, now and at the next launch.
    func testASignInOverAnUnfinishedSignOutTakesItsPlace() async throws {
        let marked = ["instances": [["origin": Self.origin, "expired": false, "signingOut": true]]]
        storage.records = try JSONSerialization.data(withJSONObject: marked)
        let host = host()
        XCTAssertEqual(host.interruptedSignOuts, [Self.origin])
        instance.polls = [json(200, ["access_token": "token-1"])]
        let outcome = try await signIn(host).outcome
        XCTAssertEqual(outcome, "signed_in")
        XCTAssertEqual(host.session(for: Self.origin)?.token, "token-1")
        let relaunched = self.host()
        XCTAssertEqual(relaunched.interruptedSignOuts, [])
        XCTAssertEqual(relaunched.launchRole, .signedIn(origin: Self.origin))
        // Nor does the end of that session sign the user out.
        XCTAssertTrue(relaunched.expire(origin: Self.origin, token: "token-1"))
        XCTAssertEqual(relaunched.signedOutOrigins, [])
        XCTAssertEqual(self.host().signedOutOrigins, [])
    }

    /// An approval the device cannot save is given back, and the session
    /// it would have replaced stays the one in use.
    func testAnApprovalThatCannotBeSavedKeepsTheSessionBefore() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = [json(200, ["access_token": "token-1"])]
        _ = try await signIn(host)
        storage.refusesRecords = true
        instance.polls = [json(200, ["access_token": "token-2"])]
        let outcome = try await signIn(host).outcome
        XCTAssertEqual(outcome, "failed")
        XCTAssertEqual(instance.revoked, ["token-2"])
        XCTAssertEqual(storage.tokens[Self.origin], "token-1")
        XCTAssertEqual(host.session(for: Self.origin)?.token, "token-1")
        XCTAssertFalse(delegate.log.contains("replaced \(Self.origin)"))
    }

    func testASignOutWhoseSessionCannotBeReadStillForgetsIt() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = [json(200, ["access_token": "token-1"])]
        _ = try await signIn(host)
        storage.unreadable = true
        await host.signOut(origin: Self.origin)
        // Nothing to revoke with, but the push key goes and the items too.
        XCTAssertEqual(delegate.signOutTokens, [nil])
        XCTAssertEqual(instance.revoked, [])
        XCTAssertNil(storage.tokens[Self.origin])
        let listed = (host.list()["instances"] as! [[String: Any]])[0]
        XCTAssertTrue(listed["user"] is NSNull)
        // Readable again later, it stays signed out.
        storage.unreadable = false
        XCTAssertNil(host.session(for: Self.origin))
        XCTAssertEqual(self.host().launchRole, .picker)
    }

    func testAddingAnInstanceAgainWaitsUntilItsRemovalFinished() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        let deleting = Gate()
        delegate.removal = deleting
        let removal = Task { await host.remove(Self.origin) }
        await deleting.waiting()
        // While what was kept for it is deleted, the address is not even
        // checked.
        let checked = expectation(description: "checked")
        checked.isInverted = true
        instance.checked = { checked.fulfill() }
        let adding = Task { await host.add(Self.origin) }
        await fulfillment(of: [checked], timeout: 0.3)
        instance.checked = nil
        deleting.open()
        let removed = await removal.value
        XCTAssertEqual(removed["removed"] as? Bool, true)
        let added = await adding.value
        XCTAssertNotNil(added["instance"])
    }

    func testKeepsTheInstancesAcrossLaunches() async throws {
        let host = host()
        _ = await host.add(Self.origin)
        instance.polls = [json(200, ["access_token": "token-1"])]
        _ = try await signIn(host)
        let again = self.host()
        XCTAssertEqual(again.launchRole, .signedIn(origin: Self.origin))
        // A list written by hand with a bad or repeated origin keeps the rest.
        storage.records = Data(
            #"{"instances":[{"origin":"https://Bad.test","expired":false},{"origin":"https://hatch.example.test","expired":false},{"origin":"https://hatch.example.test","expired":true}],"current":"https://hatch.example.test"}"#
                .utf8)
        let read = self.host()
        XCTAssertEqual((read.list()["instances"] as? [Any])?.count, 1)
    }
}
