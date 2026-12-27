import Foundation
import XCTest

@testable import HatchAppCore

/// The grant boundary of native capabilities: only granted capabilities'
/// prefixes reach NSH, the bridge answers for the shell's offer, components
/// need the grant, and sensitive capabilities also need the device's consent.
final class NativeCapabilitiesTests: XCTestCase {
    let origin = URL(string: "https://hatch.example.test")!

    struct Health: NativeCapabilityHandler {
        let methods: Set<String> = ["read"]
        let withoutConsent: Set<String> = ["read"]
        func call(_ method: String, _ args: [String: Any], scope: AppScope) async -> [String: Any] {
            ["ok": true, "method": method, "app": scope.appId]
        }
    }

    private func bridge(_ grants: NativeGrants, offered: Set<String> = [], handlers: [String: NativeCapabilityHandler] = [:]) -> HostBridge {
        HostBridge(
            origin: origin,
            scope: AppScope(appId: "app1", deploymentId: "d", rpcMethods: [:], hasData: false, nativeGrants: grants)!,
            credential: { "t" }, transport: FakeTransport(), shell: nil, offered: offered,
            capabilityHandlers: handlers)
    }

    private func host(_ grant: String) throws -> [String] {
        let object = try JSONSerialization.jsonObject(with: Data(grant.utf8)) as? [String: Any]
        XCTAssertEqual(object.map { Array($0.keys) }, ["host"])
        return object?["host"] as? [String] ?? []
    }

    func testGrantsHoldOnlyCatalogIdsHoweverTheyAreBuilt() throws {
        // A quote or wildcard in an id must never reach NSH's grant.
        let grants = NativeGrants(grants: [
            NativeGrant(capability: "health\",\"hatch.*"), NativeGrant(capability: "widget.*"),
            NativeGrant(capability: "widget"), NativeGrant(capability: "widget", params: ["x": ["y"]]),
        ])
        XCTAssertEqual(grants.grants, [NativeGrant(capability: "widget")])
        XCTAssertEqual(try host(HostCalls.grant(grants)), HostCalls.names + ["hatch.native.widget.*"])
    }

    func testTheGrantAddsOnlyTheGrantedPrefixes() throws {
        XCTAssertEqual(try host(HostCalls.grant()), HostCalls.names)
        let grants = NativeGrants(grants: [
            NativeGrant(capability: "health", params: ["types": ["steps"]]), NativeGrant(capability: "widget"),
        ])
        XCTAssertEqual(
            try host(HostCalls.grant(grants)),
            HostCalls.names + ["hatch.native.health.*", "hatch.native.widget.*"])
        let setup = EngineSetup(
            platform: "ios", route: "", packageBuild: 1, appId: "app1",
            accountDirectory: URL(fileURLWithPath: "/tmp/a"), cacheRoot: URL(fileURLWithPath: "/tmp/c"),
            grants: grants)
        XCTAssertEqual(setup.grant, HostCalls.grant(grants))
    }

    func testMediaBringsTheSoundOfTheAppsClips() throws {
        func grant(_ ids: String...) throws -> NSDictionary? {
            let grants = NativeGrants(grants: ids.map { NativeGrant(capability: $0) })
            return try JSONSerialization.jsonObject(with: Data(HostCalls.grant(grants).utf8)) as? NSDictionary
        }
        XCTAssertEqual(try grant("media"), ["host": HostCalls.names + ["hatch.native.media.*"], "audio": true])
        XCTAssertEqual(try grant("widget")?.allKeys as? [String], ["host"])
    }

    func testParsingKeepsOnlyWellFormedCatalogGrants() {
        let parsed = NativeGrants.parse([
            ["capability": "health", "params": ["types": ["steps", "sleep"]]],
            ["capability": "camera"],
            ["capability": "health", "params": [:]],
            ["capability": "widget", "params": ["x": "not-a-list"]],
            ["capability": "media"],
            "health",
        ])
        XCTAssertEqual(
            parsed,
            NativeGrants(grants: [
                NativeGrant(capability: "health", params: ["types": ["steps", "sleep"]]),
                NativeGrant(capability: "media"),
            ]))
        XCTAssertEqual(NativeGrants.parse(nil), .none)
        XCTAssertEqual(NativeGrants.parse(["capability": "health"]), .none)
    }

    func testSupportsNeedsTheOfferAndTheGrant() async {
        let grants = NativeGrants(grants: [NativeGrant(capability: "widget"), NativeGrant(capability: "health")])
        let none = await bridge(grants).call("hatch.native.supports", [:])
        XCTAssertEqual(none["capabilities"] as? [String], [])
        XCTAssertEqual(none["granted"] as? [String], ["widget", "health"])
        XCTAssertEqual(none["offered"] as? [String], [])
        XCTAssertEqual(none["catalogVersion"] as? Int, NativeCapabilities.catalogVersion)

        let some = await bridge(grants, offered: ["health", "alarm", "not-in-catalog"]).call(
            "hatch.native.supports", nil)
        XCTAssertEqual(some["capabilities"] as? [String], ["health"])
        XCTAssertEqual(some["offered"] as? [String], ["alarm", "health"])
    }

    func testCapabilityCallsNeedTheGrantAndTheOffer() async {
        let grants = NativeGrants(grants: [NativeGrant(capability: "health")])
        let refused = await bridge(grants).call("hatch.native.health.read", [:])
        XCTAssertEqual(refused["code"] as? String, "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM")
        let ungranted = await bridge(grants, offered: ["widget"]).call("hatch.native.widget.reload", [:])
        XCTAssertEqual(ungranted["code"] as? String, "ERR_ACCESS_DENIED")
        let offered = bridge(grants, offered: ["health"], handlers: ["health": Health()])
        XCTAssertEqual(offered.hostCalls, HostCalls.names + ["hatch.native.health.read"])
        XCTAssertEqual(bridge(grants).hostCalls, HostCalls.names)
        let answer = await offered.call("hatch.native.health.read", [:])
        XCTAssertEqual(answer["method"] as? String, "read")
        XCTAssertEqual(answer["app"] as? String, "app1")
        for name in ["hatch.native.health", "hatch.native.health.", "hatch.native.", "hatch.native.health.write"] {
            let bad = await offered.call(name, [:])
            XCTAssertEqual(bad["code"] as? String, "unimplemented", name)
        }
    }

    func testComponentsNeedTheGrantAndTheOffer() {
        let grants = NativeGrants(grants: [NativeGrant(capability: "media")])
        func make(_ capability: String, offered: Set<String>) -> String {
            NativeComponentGate.make(
                capability: capability, grants: grants, offered: offered, make: { "player" },
                placeholder: { "empty" })
        }
        XCTAssertEqual(make("media", offered: ["media"]), "player")
        XCTAssertEqual(make("media", offered: []), "empty")
        XCTAssertEqual(make("widget", offered: ["widget"]), "empty")
    }

    func testTheDescriptionCarriesTheGrants() async throws {
        let transport = FakeTransport()
        transport.answer = { _ in
            let view: [String: Any] = [
                "id": "app1", "slug": "notes", "name": "Notes", "currentDeploymentId": "dep9",
                "frontend": [
                    "runtime": "native", "packageBuild": 4,
                    "nativeGrants": [["capability": "health", "params": ["types": ["steps"]]]],
                ],
            ]
            return HTTPResponse(
                status: 200, body: try! JSONSerialization.data(withJSONObject: ["resource": ["view": view]]))
        }
        let client = PlatformClient(origin: origin, credential: { "t" }, transport: transport)
        let app = try await client.describeApp("notes")
        XCTAssertEqual(app.nativeGrants, NativeGrants(grants: [NativeGrant(capability: "health", params: ["types": ["steps"]])]))
    }

    // MARK: - Consent

    func testConsentScopeFollowsTheCatalog() {
        XCTAssertNil(NativeConsent.scope("widget", params: [:]))
        XCTAssertNil(NativeConsent.scope("media", params: [:]))
        XCTAssertEqual(NativeConsent.scope("media", params: ["capture": ["camera"]]), ["capture": ["camera"]])
        XCTAssertEqual(NativeConsent.scope("health", params: ["types": ["steps"]]), ["types": ["steps"]])
        XCTAssertEqual(NativeConsent.scope("alarm", params: [:]), [:])
    }

    private func directory() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("consent-\(UUID().uuidString)")
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        return url
    }

    func testConsentIsKeptPerAppOnTheDeviceAndRevocable() throws {
        let dir = try directory()
        let store = NativeConsentStore(directory: dir)
        try store.record(appId: "a1", capability: "health", scope: ["types": ["steps"]])
        try store.record(appId: "a2", capability: "health", scope: ["types": ["steps"]])

        // A new store over the same directory knows it.
        let reopened = NativeConsentStore(directory: dir)
        XCTAssertTrue(reopened.isConsented(appId: "a1", capability: "health", scope: ["types": ["steps"]]))
        XCTAssertFalse(reopened.isConsented(appId: "a1", capability: "health", scope: ["types": ["steps", "sleep"]]))
        try reopened.record(appId: "a1", capability: "health", scope: ["types": ["sleep"]])
        XCTAssertEqual(try reopened.entries().map(\.appId), ["a1", "a2"])
        XCTAssertEqual(try reopened.entries().first?.params, ["types": ["sleep", "steps"]])

        try reopened.revoke(appId: "a1", capability: "health")
        try reopened.revokeApp("a2")
        XCTAssertTrue(try reopened.entries().isEmpty)
    }

    func testACorruptConsentFileIsNoConsent() throws {
        let dir = try directory()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try Data("{not json".utf8).write(to: dir.appendingPathComponent(NativeConsentStore.fileName))
        let store = NativeConsentStore(directory: dir)
        XCTAssertFalse(store.isConsented(appId: "a1", capability: "alarm", scope: [:]))
        for record in [
            #"{"a1":{"alarm":{}}}"#, #"{"a1":{"alarm":{"params":3}}}"#,
            #"{"a1":{"alarm":{"params":{"types":"steps"}}}}"#, #"{"a1":{"alarm":{"params":{"types":[1]}}}}"#,
        ] {
            try Data(record.utf8).write(to: dir.appendingPathComponent(NativeConsentStore.fileName))
            XCTAssertFalse(store.isConsented(appId: "a1", capability: "alarm", scope: [:]), record)
        }
        try store.record(appId: "a1", capability: "alarm", scope: [:])
        XCTAssertTrue(store.isConsented(appId: "a1", capability: "alarm", scope: [:]))
    }
}
