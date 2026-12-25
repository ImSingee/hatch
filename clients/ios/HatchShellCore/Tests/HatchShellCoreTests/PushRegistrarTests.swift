import Foundation
import HatchAppCore
import XCTest

@testable import HatchShellCore

/// Push per instance, as `PushRegistrar` in `mobile/src/core/push.ts` does
/// it: what stays on the device after each outcome decides what a later
/// push can decrypt.
@MainActor
final class PushRegistrarTests: XCTestCase {
    final class Platform: PushPlatform {
        var environment = "sandbox"
        var bundleId = "com.example.todo"
        var allowed: PushPermission = .prompt
        var answersPrompt = true
        var token: String? = "ab12cd34ef56ab78"
        var shared: [String: Data] = [:]
        var records: [String: PushRecord] = [:]
        var prompts = 0
        var refusesWrites = false
        var counter: UInt8 = 0
        func deviceName() -> String { "Avery's iPhone" }
        func permission() async -> PushPermission { allowed }
        func requestPermission() async -> Bool {
            prompts += 1
            if allowed == .prompt { allowed = answersPrompt ? .granted : .denied }
            return allowed == .granted
        }
        func apnsToken() async throws -> String {
            guard let token else { throw URLError(.timedOut) }
            return token
        }
        func randomBytes(_ count: Int) -> Data {
            counter += 1
            return Data(repeating: counter, count: count)
        }
        func setSharedKey(_ key: Data, kid: String) throws { shared[kid] = key }
        func hasSharedKey(kid: String) -> Bool { shared[kid] != nil }
        func removeSharedKey(kid: String) { shared[kid] = nil }
        func record(for origin: String) -> PushRecord? { records[origin] }
        func setRecord(_ record: PushRecord, for origin: String) throws {
            if refusesWrites { throw URLError(.cannotWriteToFile) }
            records[origin] = record
        }
        func removeRecord(for origin: String) { records[origin] = nil }
    }

    final class Account: PushAccount, @unchecked Sendable {
        var registered: [[String: Any]] = []
        /// An instance from before `app_id`: it ignores the field.
        var ignoresAppId = false
        var unregistered = 0
        var refuses = false
        /// What a registration fails with, in place of an answer.
        var failure: Error?
        var unregisterFails = false
        var gate: Gate?
        /// Answers the registration even once the caller is cancelled.
        var answersAnyway = false
        func register(_ fields: [String: Any]) async throws -> String? {
            if answersAnyway { try? await gate?.wait() } else { try await gate?.wait() }
            if refuses { throw URLError(.badServerResponse) }
            if let failure { throw failure }
            registered.append(fields)
            return ignoresAppId ? nil : fields["appId"] as? String
        }
        func unregister() async throws {
            if unregisterFails { throw URLError(.timedOut) }
            unregistered += 1
        }
    }

    let origin = "https://hatch.example"
    var platform: Platform!
    var account: Account!
    var registrar: PushRegistrar!

    override func setUp() async throws {
        platform = Platform()
        account = Account()
        registrar = PushRegistrar(platform: platform)
    }

    func testEnablingSharesOneKeyWithTheInstanceAndTheExtension() async throws {
        let result = await registrar.enable(origin, account: account)
        XCTAssertEqual(result, .state(enabled: true, permission: .granted))
        let record = try XCTUnwrap(platform.records[origin])
        XCTAssertEqual(record.key.count, 32)
        XCTAssertEqual(platform.shared[record.kid], record.key)
        let sent = try XCTUnwrap(account.registered.first)
        XCTAssertEqual(sent["platform"] as? String, "ios")
        XCTAssertEqual(sent["apnsToken"] as? String, "ab12cd34ef56ab78")
        XCTAssertEqual(sent["apnsEnvironment"] as? String, "sandbox")
        XCTAssertEqual(sent["apnsTopic"] as? String, "com.example.todo")
        XCTAssertNil(sent["appId"])
        XCTAssertEqual(sent["e2eKeyId"] as? String, record.kid)
        XCTAssertEqual(sent["e2eKey"] as? String, PushRegistrar.base64url(record.key))
        XCTAssertEqual((sent["e2eKey"] as? String)?.count, 43)
        let state = await registrar.state(origin)
        XCTAssertTrue(state.enabled)
        // Enabling again keeps the key: pushes in flight still decrypt.
        _ = await registrar.enable(origin, account: account)
        XCTAssertEqual(platform.records[origin], record)
        XCTAssertEqual(account.registered.count, 2)
    }

    func testAnAppMadeForOneAppAsksForThatAppsNotificationsAlone() async throws {
        registrar = PushRegistrar(platform: platform, onlyApp: "app1")
        let on = await registrar.enable(origin, account: account)
        XCTAssertEqual(on, .state(enabled: true, permission: .granted))
        XCTAssertEqual(account.registered.first?["appId"] as? String, "app1")
        XCTAssertEqual(account.unregistered, 0)

        // The instance went back to a version that ignores the field, and
        // now has this device as one for every App: push goes off.
        account.ignoresAppId = true
        account.unregisterFails = true
        await registrar.refresh(origin, account: account)
        XCTAssertTrue(platform.shared.isEmpty)
        XCTAssertEqual(platform.records[origin]?.disabling, true)
        // Not confirmed yet, so the next launch asks again.
        account.unregisterFails = false
        await registrar.refresh(origin, account: account)
        XCTAssertEqual(account.registered.count, 2)
        XCTAssertEqual(account.unregistered, 1)
        XCTAssertNil(platform.records[origin])

        // Turned on at such an instance: refused, and nothing is left.
        var announced = 0
        registrar.registered = { _ in announced += 1 }
        guard case .failed(let code, _) = await registrar.enable(origin, account: account) else {
            return XCTFail("an ordinary registration turned push on")
        }
        XCTAssertEqual(code, "registration_failed")
        XCTAssertEqual(account.unregistered, 2)
        XCTAssertEqual(announced, 0)
        XCTAssertTrue(platform.records.isEmpty)
        XCTAssertTrue(platform.shared.isEmpty)

        // The same, and the instance did not confirm it is off again: the
        // next launch asks for that.
        account.unregisterFails = true
        _ = await registrar.enable(origin, account: account)
        XCTAssertEqual(platform.records[origin]?.disabling, true)
        XCTAssertTrue(platform.shared.isEmpty)
        account.unregisterFails = false
        await registrar.refresh(origin, account: account)
        XCTAssertEqual(account.unregistered, 3)
        XCTAssertNil(platform.records[origin])
    }

    func testStopsAskingOnceTheAppIsGone() async {
        registrar = PushRegistrar(platform: platform, onlyApp: "app1")
        _ = await registrar.enable(origin, account: account)
        // A proxy's 404 while the instance restarts says nothing of the App.
        account.failure = PlatformError(code: "not_found", message: "404", fromPlatform: false)
        await registrar.refresh(origin, account: account)
        XCTAssertNotNil(platform.records[origin])
        account.failure = PlatformError(code: "not_found", message: "App not found")
        await registrar.refresh(origin, account: account)
        XCTAssertTrue(platform.records.isEmpty)
        XCTAssertTrue(platform.shared.isEmpty)
        account.failure = nil
        await registrar.refresh(origin, account: account)
        XCTAssertEqual(account.registered.count, 1)
    }

    func testReadsTheAppTheInstanceLimitedTheDeviceTo() async throws {
        for (device, app) in [(#""onlyApp":{"appId":"app1"}"#, "app1"), (#""platform":"ios""#, nil)] {
            let transport = FakeTransport { _ in
                HTTPResponse(status: 200, body: Data(#"{"destination":{"id":"d1","device":{\#(device)}}}"#.utf8))
            }
            let account = PlatformPushAccount(origin: URL(string: origin)!, token: "t", transport: transport)
            let limitedTo = try await account.register([:])
            XCTAssertEqual(limitedTo, app)
        }
    }

    func testAFailedEnableLeavesNoKeyBehind() async {
        platform.answersPrompt = false
        let denied = await registrar.enable(origin, account: account)
        XCTAssertEqual(denied, .failed(code: "permission_denied", message: "Notifications are turned off for this app."))
        XCTAssertTrue(platform.records.isEmpty)

        platform.allowed = .granted
        account.refuses = true
        guard case .failed(let code, _) = await registrar.enable(origin, account: account) else {
            return XCTFail("a refused registration enabled push")
        }
        XCTAssertEqual(code, "registration_failed")
        XCTAssertTrue(platform.records.isEmpty)
        XCTAssertTrue(platform.shared.isEmpty)

        account.refuses = false
        platform.token = nil
        guard case .failed(let tokenCode, _) = await registrar.enable(origin, account: account) else {
            return XCTFail("enabled without a token")
        }
        XCTAssertEqual(tokenCode, "registration_failed")
        XCTAssertTrue(platform.shared.isEmpty)
    }

    func testDisablingDropsTheKeyEvenWhenTheInstanceIsGone() async {
        _ = await registrar.enable(origin, account: account)
        let kid = platform.records[origin]!.kid
        await registrar.disable(origin, account: nil)
        XCTAssertNil(platform.records[origin])
        XCTAssertNil(platform.shared[kid])
        XCTAssertEqual(account.unregistered, 0)
        _ = await registrar.enable(origin, account: account)
        await registrar.disable(origin, account: account)
        XCTAssertEqual(account.unregistered, 1)
        XCTAssertTrue(platform.shared.isEmpty)
    }

    func testPushIsNotOnUntilTheInstanceRegisteredIt() async {
        let gate = Gate()
        account.gate = gate
        let enabling = Task { await registrar.enable(origin, account: account) }
        await gate.waiting()
        // Asked meanwhile (settings opened again): still off.
        let during = await registrar.state(origin)
        XCTAssertFalse(during.enabled)
        gate.open()
        _ = await enabling.value
        let after = await registrar.state(origin)
        XCTAssertTrue(after.enabled)
    }

    func testATurnOffTheInstanceDidNotConfirmStaysAskedFor() async throws {
        _ = await registrar.enable(origin, account: account)
        let kid = try XCTUnwrap(platform.records[origin]).kid
        account.unregisterFails = true
        guard case .failed(let code, _) = await registrar.turnOff(origin, account: account) else {
            return XCTFail("an unconfirmed turn-off answered off")
        }
        XCTAssertEqual(code, "registration_failed")
        // Nothing decrypts any more, but push reads as on: turning it off
        // again asks the instance again.
        XCTAssertNil(platform.shared[kid])
        XCTAssertEqual(platform.records[origin]?.disabling, true)
        let state = await registrar.state(origin)
        XCTAssertTrue(state.enabled)
        // A launch's refresh asks again instead of registering.
        await registrar.refresh(origin, account: account, token: "ffeeddccbbaa0099")
        XCTAssertEqual(account.registered.count, 1)
        XCTAssertNil(platform.shared[kid])
        account.unregisterFails = false
        await registrar.refresh(origin, account: account)
        XCTAssertNil(platform.records[origin])
        XCTAssertEqual(account.unregistered, 1)

        // Turned on again before the instance confirmed: on, with the key.
        _ = await registrar.enable(origin, account: account)
        account.unregisterFails = true
        _ = await registrar.turnOff(origin, account: account)
        let again = await registrar.enable(origin, account: account)
        XCTAssertEqual(again, .state(enabled: true, permission: .granted))
        let record = try XCTUnwrap(platform.records[origin])
        XCTAssertNil(record.disabling)
        XCTAssertEqual(platform.shared[record.kid], record.key)
        // A turn-off this device cannot write down changes nothing: push
        // stays on, with its key, and the instance is not asked.
        let kept = try XCTUnwrap(platform.records[origin])
        platform.refusesWrites = true
        let unwritten = await registrar.turnOff(origin, account: account)
        guard case .failed(let unwrittenCode, _) = unwritten else { return XCTFail("an unwritten turn-off answered off") }
        XCTAssertEqual(unwrittenCode, "registration_failed")
        XCTAssertEqual(platform.records[origin], kept)
        XCTAssertEqual(platform.shared[kept.kid], kept.key)
        XCTAssertEqual(account.unregistered, 1)
        let stillOn = await registrar.state(origin)
        XCTAssertTrue(stillOn.enabled)
        platform.refusesWrites = false
        // A confirmed turn-off is off.
        account.unregisterFails = false
        let off = await registrar.turnOff(origin, account: account)
        XCTAssertEqual(off, .state(enabled: false, permission: .granted))
        XCTAssertNil(platform.records[origin])
        XCTAssertTrue(platform.shared.isEmpty)
    }

    func testRefreshSendsANewTokenOnlyWhilePushIsOn() async {
        await registrar.refresh(origin, account: account, token: "ffeeddccbbaa0099")
        XCTAssertTrue(account.registered.isEmpty)
        _ = await registrar.enable(origin, account: account)
        await registrar.refresh(origin, account: account, token: "FFEEDDCCBBAA0099")
        XCTAssertEqual(account.registered.last?["apnsToken"] as? String, "ffeeddccbbaa0099")
        // Turned off in the system settings: nothing is sent, nothing asked.
        platform.allowed = .denied
        await registrar.refresh(origin, account: account)
        XCTAssertEqual(account.registered.count, 2)
        XCTAssertEqual(platform.prompts, 1)
    }

    /// A launch registers once: a token a registration already sent, which
    /// the system hands on afterwards, is not sent again. A launch's own
    /// refresh and another token are.
    func testSendsATokenAnInstanceHasOnlyOnce() async {
        _ = await registrar.enable(origin, account: account)
        XCTAssertEqual(account.registered.count, 1)
        await registrar.refresh(origin, account: account, token: "AB12CD34EF56AB78")
        XCTAssertEqual(account.registered.count, 1)
        await registrar.refresh(origin, account: account)
        XCTAssertEqual(account.registered.count, 2)
        await registrar.refresh(origin, account: account, token: "ffeeddccbbaa0099")
        XCTAssertEqual(account.registered.count, 3)
        // A registration the instance refused sends the token again.
        account.refuses = true
        await registrar.refresh(origin, account: account, token: "0011223344556677")
        account.refuses = false
        await registrar.refresh(origin, account: account, token: "0011223344556677")
        XCTAssertEqual(account.registered.count, 4)
    }

    func testOneInstanceRunsOneOperationAtATime() async {
        // A disable that starts while an enable runs comes after it, so
        // the key the enable wrote does not outlive the switch.
        let enable = Task { await registrar.enable(origin, account: account) }
        let disable = Task { await registrar.disable(origin, account: account) }
        _ = await enable.value
        await disable.value
        XCTAssertNil(platform.records[origin])
        XCTAssertTrue(platform.shared.isEmpty)
    }

    func testASessionThatEndsWaitsForNoSlowInstance() async {
        // Registration hangs on an instance that does not answer; a refresh
        // waits behind it. The sign-out stops both instead of waiting.
        platform.allowed = .granted
        let gate = Gate()
        account.gate = gate
        let enabling = Task { await registrar.enable(origin, account: account) }
        await gate.waiting()
        let refreshing = Task { await registrar.refresh(origin, account: account) }
        for _ in 0..<5 { await Task.yield() }
        var answered = false
        let late = Task { @MainActor in
            try await Task.sleep(nanoseconds: 2_000_000_000)
            answered = true
            gate.open()
        }
        await registrar.disable(origin, account: account)
        XCTAssertFalse(answered, "the sign-out waited for the instance")
        late.cancel()
        let enabled = await enabling.value
        guard case .failed = enabled else { return XCTFail("a cancelled enable answered \(enabled)") }
        await refreshing.value
        XCTAssertTrue(platform.records.isEmpty)
        XCTAssertTrue(platform.shared.isEmpty)
        XCTAssertTrue(account.registered.isEmpty)
        XCTAssertEqual(account.unregistered, 1)
        let state = await registrar.state(origin)
        XCTAssertFalse(state.enabled)
    }

    /// The instance registers the device just as the session ends: the
    /// enable does not answer on, and the sign-out leaves nothing.
    func testAnEnableTheSessionEndedDuringIsNotOn() async {
        platform.allowed = .granted
        let gate = Gate()
        account.gate = gate
        account.answersAnyway = true
        let enabling = Task { await registrar.enable(origin, account: account) }
        await gate.waiting()
        await registrar.disable(origin, account: account)
        let enabled = await enabling.value
        guard case .failed = enabled else { return XCTFail("an enable the session ended answered \(enabled)") }
        XCTAssertTrue(platform.records.isEmpty)
        XCTAssertTrue(platform.shared.isEmpty)
        let state = await registrar.state(origin)
        XCTAssertFalse(state.enabled)
    }

    func testReadsOnlyWellFormedRecords() throws {
        let good = PushRecord(kid: "kid-0123456789", key: Data(repeating: 1, count: 32))
        XCTAssertEqual(PushRecord(reading: try JSONEncoder().encode(good)), good)
        for bad in [
            PushRecord(kid: "short", key: Data(repeating: 1, count: 32)),
            PushRecord(kid: "kid-0123456789", key: Data(repeating: 1, count: 16)),
            PushRecord(kid: "kid/012345678", key: Data(repeating: 1, count: 32)),
        ] {
            XCTAssertNil(PushRecord(reading: try JSONEncoder().encode(bad)))
        }
        XCTAssertNil(PushRecord(reading: Data("{}".utf8)))
    }
}
