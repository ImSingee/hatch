import Foundation
import XCTest

@testable import HatchAppCore
@testable import HatchShellCore

/// What ends an App's consent on this device, and what does not.
@MainActor
final class NativeStandingTests: XCTestCase {
    private let origin = "https://hatch.example.test"
    private let avery = DeviceAccount(origin: "https://hatch.example.test", user: "u1")
    private var directory: URL!
    private var store: NativeConsentStore!
    private var session: (token: String, user: HostUser)?
    /// The Apps that keep something by a consent.
    private var holders: Set<String> = []
    private var describe: (String) async throws -> AppDescription = { _ in throw URLError(.notConnectedToInternet) }
    private var asked: [String] = []
    private var described: [String] = []
    private var refused: [String] = []
    private var failures = 0

    override func setUp() async throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("standing-\(UUID().uuidString)")
        store = NativeConsentStore(directory: directory)
        session = ("token-1", HostUser(id: "u1", name: "Avery", email: nil))
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: directory) }

    private func standing(_ capabilities: Set<String> = ["alarm"], onlyApp: String? = nil) -> NativeStanding {
        NativeStanding(
            capabilities: capabilities, onlyApp: onlyApp,
            shell: .init(
                store: { [unowned self] _ in store }, session: { [unowned self] _ in session },
                describe: { [unowned self] _, _, appId in
                    asked.append(appId)
                    return try await describe(appId)
                },
                holders: { [unowned self] _ in holders },
                withdrawn: { [unowned self] _, appId, _ in holders.remove(appId) },
                described: { [unowned self] _, app in described.append(app.name) },
                refused: { [unowned self] _, token in refused.append(token) },
                failed: { [unowned self] _ in failures += 1 }))
    }

    private func allow(_ appId: String) throws {
        try store.record(appId: appId, capability: "alarm", scope: [:])
        holders.insert(appId)
    }

    private func app(
        _ appId: String = "notes", runtime: String? = "native", archived: Bool = false, grants: [String] = ["alarm"]
    ) -> AppDescription {
        AppDescription(
            appId: appId, slug: "memo", name: "Memo", runtime: runtime, packageBuild: 1, deploymentId: "dep1",
            rpcMethods: [:], hasData: false, archived: archived,
            nativeGrants: NativeGrants(grants: grants.map { NativeGrant(capability: $0, params: [:]) }))
    }

    func testOnlyADefiniteAnswerEndsTheConsentAndWhatWasKeptByIt() async throws {
        func fails(_ error: Error) -> (String) async throws -> AppDescription { { _ in throw error } }
        let live = app()
        let archived = app(archived: true)
        let ungranted = app(grants: ["widget"])
        let web = app(runtime: "web")
        let other = app("other", grants: [])
        let answers: [(String, (String) async throws -> AppDescription, Bool)] = [
            ("archived", { _ in archived }, false), ("no grant", { _ in ungranted }, false),
            ("a web App now", { _ in web }, false),
            ("deleted", fails(PlatformError(code: "not_found", message: "")), false),
            ("as before", { _ in live }, true), ("another App", { _ in other }, true),
            ("offline", fails(URLError(.notConnectedToInternet)), true),
            ("down", fails(PlatformError(code: "unavailable", message: "")), true),
            ("a proxy's 404", fails(PlatformError(code: "not_found", message: "", fromPlatform: false)), true),
            ("a proxy's 401", fails(PlatformError(code: "unauthenticated", message: "", fromPlatform: false)), true),
            ("signed out there", fails(PlatformError(code: "unauthenticated", message: "")), true),
        ]
        for (name, answer, stays) in answers {
            try allow("notes")
            describe = answer
            refused = []
            described = []
            await standing().check(origin)
            XCTAssertEqual(store.stands(appId: "notes", capability: "alarm", scope: [:]), stays, name)
            XCTAssertEqual(holders, stays ? ["notes"] : [], name)
            XCTAssertEqual(refused, name == "signed out there" ? ["token-1"] : [], name)
            XCTAssertEqual(described.isEmpty, !["archived", "no grant", "a web App now", "as before"].contains(name), name)
        }
    }

    /// A build for another App, under the same bundle id, ran here before.
    func testAnAppMadeForOneAppKeepsNoOthersConsent() async throws {
        try allow("notes")
        try allow("tea")
        let standing = standing(onlyApp: "notes")
        XCTAssertEqual(try standing.consents(avery).map(\.appId), ["notes"])
        // Offline: nobody has to be asked.
        await standing.check(origin)
        XCTAssertEqual(try store.entries().map(\.appId), ["notes"])
        XCTAssertEqual(holders, ["notes"])
        XCTAssertEqual(asked, ["notes"])
    }

    /// The answer to a session that ended says nothing of the next one's
    /// user, who may be another.
    func testAnAnswerThatComesAfterTheSessionChangedChangesNothing() async throws {
        try allow("notes")
        try allow("tea")
        describe = { [unowned self] _ in
            session = ("token-2", HostUser(id: "u2", name: "Blake", email: nil))
            throw PlatformError(code: "not_found", message: "")
        }
        await standing().check(origin)
        XCTAssertEqual(try store.entries().map(\.appId), ["notes", "tea"])
        XCTAssertEqual(asked, ["notes"])
        // Nobody is signed in: nobody is asked about.
        session = nil
        await standing().check(origin)
        XCTAssertEqual(asked, ["notes"])
    }

    func testOneAppsFailureKeepsNoOtherFromBeingAskedAbout() async throws {
        try allow("notes")
        try allow("tea")
        // Something kept with no consent any more is asked about too.
        holders.insert("wake")
        describe = { appId in
            throw PlatformError(code: appId == "notes" ? "internal" : "not_found", message: "")
        }
        await standing().check(origin)
        XCTAssertEqual(asked, ["notes", "tea", "wake"])
        XCTAssertEqual(holders, ["notes"])
        XCTAssertEqual(try store.entries().map(\.appId), ["notes"])
        // A shell that offers nothing sensitive has nothing to ask.
        asked = []
        await standing([]).check(origin)
        XCTAssertEqual(asked, [])
    }

    func testTheUserHearsWhenAConsentCouldNotBeTakenBack() async throws {
        try allow("notes")
        try allow("tea")
        let standing = standing()
        let written = await standing.withdraw(avery, appId: "notes", capability: "alarm")
        XCTAssertTrue(written)
        XCTAssertEqual(try standing.consents(avery).map(\.appId), ["tea"])
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: directory.path)
        let unwritten = await standing.withdraw(avery, appId: "tea", capability: "alarm")
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        XCTAssertFalse(unwritten)
        XCTAssertEqual(try standing.consents(avery).map(\.appId), ["tea"])
        // What it kept goes all the same.
        XCTAssertEqual(holders, [])
        // One that is gone needs no writing.
        let gone = await standing.withdraw(avery, appId: "notes", capability: "alarm")
        XCTAssertTrue(gone)
    }

    func testConsentsThatCannotBeReadEndNothing() async throws {
        try allow("notes")
        let file = directory.appendingPathComponent(NativeConsentStore.fileName)
        try Data("{".utf8).write(to: file)
        let live = app()
        describe = { _ in live }
        XCTAssertThrowsError(try standing().consents(avery))
        await standing().check(origin)
        // What is kept is asked about all the same.
        XCTAssertEqual(asked, ["notes"])
        XCTAssertEqual(holders, ["notes"])
        XCTAssertGreaterThan(failures, 0)
    }
}
