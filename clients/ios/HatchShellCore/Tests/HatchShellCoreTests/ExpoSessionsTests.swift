import Foundation
import HatchAppCore
import XCTest

@testable import HatchShellCore

/// The Expo app's sessions, which the Release app replaces under the same
/// identifier: revoked on their instances and deleted, never adopted.
@MainActor
final class ExpoSessionsTests: XCTestCase {
    final class Keychain: LegacyKeychain {
        var services: [String: [String: Data]] = [:]
        var locked: Set<String> = []
        func items(service: String) throws -> [(account: String, value: Data)] {
            if locked.contains(service) { throw CocoaError(.fileReadNoPermission) }
            return (services[service] ?? [:]).map { ($0.key, $0.value) }
        }
        func delete(service: String, account: String) { services[service]?[account] = nil }
        func deleteAll(service: String) { services[service] = nil }
        var left: [String: [String]] {
            services.compactMapValues { $0.isEmpty ? nil : $0.keys.sorted() }
        }
    }

    func testRevokesEachKnownSessionThenDeletesEverythingTheExpoAppKept() async throws {
        let a = "https://a.example.test", b = "https://b.example.test"
        let keychain = Keychain()
        keychain.services["app:no-auth"] = [
            "hatch.mobile.instances.v1": try JSONSerialization.data(withJSONObject: [b]),
            // The active origin as is, not JSON.
            "hatch.mobile.active.v1": Data(a.utf8),
            // Not the Expo app's: kept.
            "something.else": Data("x".utf8),
        ]
        keychain.services["app.hatch.mobile.credentials:no-auth"] = [
            "hatch.mobile.token.v1.\(ExpoSessions.sha256(a))": Data("token-a".utf8),
            "hatch.mobile.token.v1.\(ExpoSessions.sha256(b))": Data("token-b".utf8),
            // An instance the list no longer names: nothing to revoke it with.
            "hatch.mobile.token.v1.\(ExpoSessions.sha256("https://gone.example.test"))": Data("token-c".utf8),
        ]
        keychain.services["app.hatch.mobile.preferences:no-auth"] = ["navigation-v1": Data("{}".utf8)]
        keychain.services["app.hatch.mobile.push:no-auth"] = ["hatch.mobile.push.v1.x": Data("{}".utf8)]

        /// The instances that answer, and the sessions they were asked to end.
        final class Instances: @unchecked Sendable {
            let lock = NSLock()
            var reachable: Set<String> = []
            var revoked: [String] = []
        }
        let instances = Instances()
        instances.reachable = [a]
        let transport = FakeTransport { request in
            guard request.url.path == "/api/auth/sign-out", let host = request.url.host else { return nil }
            return instances.lock.withLock {
                guard instances.reachable.contains("https://\(host)") else { return nil }
                instances.revoked.append(request.headers["authorization"] ?? "")
                return json(200, ["success": true])
            }
        }
        var revoked: [String] { instances.lock.withLock { instances.revoked } }
        let client = InstanceClient(transport: transport)

        // A Keychain out of reach is not an empty one: without the list of
        // origins no token is deleted unrevoked.
        keychain.locked = ["app:no-auth"]
        do {
            _ = try await ExpoSessions.retire(keychain: keychain, client: client)
            XCTFail("a locked Keychain was taken for an empty one")
        } catch {}
        keychain.locked = []
        XCTAssertEqual(revoked, [])
        XCTAssertEqual(keychain.left["app.hatch.mobile.credentials:no-auth"]?.count, 3)

        // b does not answer: its session stays for the next launch.
        let first = try await ExpoSessions.retire(keychain: keychain, client: client)
        XCTAssertFalse(first)
        XCTAssertEqual(revoked, ["Bearer token-a"])
        XCTAssertEqual(
            keychain.left["app.hatch.mobile.credentials:no-auth"], ["hatch.mobile.token.v1.\(ExpoSessions.sha256(b))"])
        XCTAssertNotNil(keychain.services["app:no-auth"]?["hatch.mobile.instances.v1"])

        instances.lock.withLock { _ = instances.reachable.insert(b) }
        let second = try await ExpoSessions.retire(keychain: keychain, client: client)
        XCTAssertTrue(second)
        XCTAssertEqual(revoked, ["Bearer token-a", "Bearer token-b"])
        XCTAssertEqual(keychain.left, ["app:no-auth": ["something.else"]])
    }

    func testNamesTheInstancesTheExpoAppKnewTheOneItShowedFirst() throws {
        let keychain = Keychain()
        XCTAssertEqual(try ExpoSessions.origins(keychain: keychain), [])
        keychain.services["app:no-auth"] = [
            "hatch.mobile.instances.v1": try JSONSerialization.data(
                withJSONObject: ["https://b.example.test", "https://a.example.test", 7, "not an address"]),
            "hatch.mobile.active.v1": Data("https://a.example.test".utf8),
        ]
        XCTAssertEqual(
            try ExpoSessions.origins(keychain: keychain), ["https://a.example.test", "https://b.example.test"])
        // Out of reach is not an empty list.
        keychain.locked = ["app:no-auth"]
        XCTAssertThrowsError(try ExpoSessions.origins(keychain: keychain))
    }

    func testTheLastAttemptDeletesASessionWhoseInstanceNeverAnswered() async throws {
        let gone = "https://gone.example.test"
        let keychain = Keychain()
        keychain.services["app:no-auth"] = ["hatch.mobile.active.v1": Data(gone.utf8)]
        keychain.services["app.hatch.mobile.credentials:no-auth"] = [
            "hatch.mobile.token.v1.\(ExpoSessions.sha256(gone))": Data("token-gone".utf8)
        ]
        let client = InstanceClient(transport: FakeTransport { _ in nil })
        let before = try await ExpoSessions.retire(keychain: keychain, client: client)
        XCTAssertFalse(before)
        XCTAssertFalse(keychain.left.isEmpty)
        let last = try await ExpoSessions.retire(keychain: keychain, client: client, last: true)
        XCTAssertTrue(last)
        XCTAssertEqual(keychain.left, [:])
    }
}
