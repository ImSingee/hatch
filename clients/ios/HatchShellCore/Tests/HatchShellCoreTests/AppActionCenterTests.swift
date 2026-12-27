import Foundation
import HatchAppCore
import XCTest

@testable import HatchShellCore

@MainActor
final class AppActionCenterTests: XCTestCase {
    private let one = "https://one.example"
    private let two = "https://two.example:8443"

    /// What an instance answers, by its origin.
    private final class Instance: @unchecked Sendable {
        var apps: [[String: Any]] = []
        var offers: [[String: Any]] = []
        /// Refuses every call with this.
        var refusal: HTTPResponse?
        /// Runs before `ListAppActions` or a refusal answers.
        var answering: () -> Void = {}
    }

    private var instances: [String: Instance] = [:]
    private var sessions: [String: (token: String, user: HostUser)] = [:]
    private var expired: Set<String> = []
    private var runs: [(request: [String: Any], origin: String, limit: TimeInterval)] = []
    private var outcome: AppRequestOutcome = .answered(AppAnswer(ok: true, fields: ["say": "Logged."]), open: false)
    private var changes = 0
    private let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    private lazy var transport = FakeTransport { [unowned self] in answer($0) }

    override func setUp() async throws {
        for origin in [one, two] {
            instances[origin] = Instance()
            sessions[origin] = ("token-\(origin)", HostUser(id: "u1", name: "Ann", email: "ann@example.com"))
        }
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: root) }

    /// Every answer waits for its first signal, off the main thread.
    nonisolated(unsafe) private var hold: DispatchSemaphore?
    /// The same for the icons alone.
    nonisolated(unsafe) private var holdIcons: DispatchSemaphore?

    nonisolated private func answer(_ request: HTTPRequest) -> HTTPResponse? {
        if let hold = request.url.lastPathComponent == "icon" ? holdIcons ?? hold : hold {
            hold.wait()
            hold.signal()
        }
        return DispatchQueue.main.sync {
            MainActor.assumeIsolated {
                let url = request.url
                let origin = "\(url.scheme!)://\(url.host!)\(url.port.map { ":\($0)" } ?? "")"
                guard let instance = instances[origin] else { return nil }
                if let refusal = instance.refusal {
                    instance.answering()
                    return refusal
                }
                switch url.lastPathComponent {
                case "ListApps": return json(200, ["resources": instance.apps])
                case "ListAppActions":
                    let id = body(request)["id"] as? String
                    let answer = json(
                        200, ["apps": instance.offers.filter { id == nil || $0["appId"] as? String == id }])
                    instance.answering()
                    return answer
                case "icon": return HTTPResponse(status: 200, body: Data([0x89, 0x50, 0x4E, 0x47, 1]))
                default: return nil
                }
            }
        }
    }

    private func center(onlyApp: String? = nil) -> AppActionCenter {
        AppActionCenter(
            onlyApp: onlyApp,
            shell: .init(
                origins: { [self] in [one, two].filter { sessions[$0] != nil && !expired.contains($0) } },
                session: { [self] in expired.contains($0) ? nil : sessions[$0] },
                account: { [self] origin in sessions[origin].map { ($0.user, expired.contains(origin)) } },
                directory: { [root] in root.appendingPathComponent("\(InstanceDirectories.key($0.origin))/\($0.user)") },
                transport: transport,
                run: { [self] request, origin, limit in
                    runs.append((request.payload("r1"), origin, limit))
                    return outcome
                },
                refused: { [self] origin, token in
                    if sessions[origin]?.token == token { expired.insert(origin) }
                },
                changed: { [self] in changes += 1 }))
    }

    private func app(_ id: String, _ name: String, slug: String? = nil, icon: String? = nil, archived: Bool = false)
        -> [String: Any]
    {
        var app: [String: Any] = [
            "id": id, "slug": slug ?? id, "name": name,
            "view": ["status": archived ? "archived" : "active", "capabilities": ["frontend", "backend"]],
        ]
        if let icon { app["iconPath"] = icon }
        return app
    }

    private let water: [String: Any] = [
        "name": "log-water", "title": "Log water",
        "inputs": [
            ["name": "amount", "type": "number", "title": "Amount", "ask": "How many millilitres?"],
            ["name": "drink", "type": "choice", "title": "Drink", "options": ["Water", "Tea"], "defaultValue": "Water"],
        ],
    ]

    private func offer(_ id: String, _ name: String, slug: String? = nil, _ actions: [[String: Any]]) -> [String: Any] {
        ["appId": id, "slug": slug ?? id, "name": name, "actions": actions]
    }

    private func garden(_ origin: String) {
        instances[origin]!.apps = [app("garden", "Garden")]
        instances[origin]!.offers = [offer("garden", "Garden", [water])]
    }

    private func id(_ name: String = "log-water", _ app: String = "garden", on origin: String? = nil) -> ShortcutActionID {
        ShortcutActionID(app: ShortcutAppID(origin: origin ?? one, appId: app), name: name)
    }

    // MARK: - The lists

    func testIdsAreReadAsTheyAreWritten() {
        XCTAssertEqual(id(on: two).string, "https://two.example:8443#garden#log-water")
        XCTAssertEqual(ShortcutActionID(string: id(on: two).string), id(on: two))
        for bad in ["", "#", "https://one.example#garden", "#garden#log", "https://one.example#../x#log", "a#garden#"] {
            XCTAssertNil(ShortcutActionID(string: bad), bad)
        }
    }

    /// All instances at once, those opened last first; a name that several
    /// Apps have says which one it is.
    func testTheUserPicksFromEveryInstance() async {
        instances[one]!.apps = [
            app("a1", "Atlas"), app("garden", "Garden"), app("g2", "Garden", slug: "garden-2"), app("gone", "Old", archived: true),
        ]
        instances[one]!.offers = [offer("garden", "Garden", [water, ["name": "next", "title": "When next?"]])]
        garden(two)
        let center = center()
        await center.refresh()
        center.opened("garden", on: two)
        XCTAssertEqual(
            center.apps().map { "\($0.title)|\($0.subtitle ?? "-")" },
            ["Garden|two.example:8443", "Atlas|", "Garden|garden-2 · one.example", "Garden|garden · one.example"])
        XCTAssertEqual(
            center.actions().map { "\($0.title)|\($0.subtitle ?? "-")" },
            [
                "Log water|Garden · two.example:8443", "Log water|Garden · garden · one.example",
                "When next?|Garden · garden · one.example",
            ])
        XCTAssertEqual(center.actions(matching: "garden next").map(\.id), [id("next")])
        XCTAssertEqual(center.apps(matching: "atl").map(\.title), ["Atlas"])
        XCTAssertEqual(center.options(id()), ["Water", "Tea"])
        let address = try? await center.address(ShortcutAppID(origin: one, appId: "g2"))
        XCTAssertEqual(address, "garden-2")

        // Signing out of one takes only its own.
        sessions[one] = nil
        center.signedOut(one)
        XCTAssertEqual(center.actions().map { "\($0.title)|\($0.subtitle ?? "-")" }, ["Log water|Garden"])
        // What a saved shortcut holds is still there, to say so when it runs.
        XCTAssertEqual(center.actions([id("next")]).map { "\($0.title)|\($0.subtitle ?? "-")" }, ["next|one.example"])
    }

    /// Hatch reads the lists as it starts, which is when the picker asks for
    /// them. A slow instance costs the user a moment, not the picker.
    func testThePickerWaitsForTheReadUnderWayButNotForLong() async {
        garden(one)
        sessions[two] = nil
        let gate = DispatchSemaphore(value: 0)
        hold = gate
        let center = center()
        let start = Task { await center.refresh() }
        let asked = Date()
        await center.renew(within: 0.1)
        XCTAssertGreaterThanOrEqual(Date().timeIntervalSince(asked), 0.1)
        XCTAssertEqual(center.actions(), [])
        gate.signal()
        await center.renew(within: 20)
        XCTAssertEqual(center.actions().map(\.id), [id()])
        await start.value
        XCTAssertEqual(transport.requests.count, 2)
    }

    /// Icons take as long as they take: what the Apps offer is read again
    /// meanwhile, and the icons it names then are read after those.
    func testSlowIconsHoldUpNoList() async throws {
        garden(one)
        sessions[two] = nil
        let offerIcon = { [self] (version: String) in
            instances[one]!.apps = [app("garden", "Garden", icon: "/api/app/garden/icon?v=\(version)")]
        }
        offerIcon("k1")
        let gate = DispatchSemaphore(value: 0)
        holdIcons = gate
        let icons = { [self] in transport.requests.compactMap { $0.url.lastPathComponent == "icon" ? $0.url.query : nil } }
        let center = center()
        let start = Task { await center.refresh(now: Date().addingTimeInterval(-AppActionCenter.interval)) }
        while icons().isEmpty { try await Task.sleep(nanoseconds: 1_000_000) }

        offerIcon("k2")
        instances[one]!.offers = [offer("garden", "Garden", [water, ["name": "next", "title": "When next?"]])]
        await center.renew(within: 1)
        XCTAssertEqual(center.actions().map(\.id), [id(), id("next")])

        gate.signal()
        await center.renew(within: 20)
        XCTAssertEqual(icons(), ["v=k1&size=128", "v=k2&size=128"])
        await start.value
    }

    func testTheAppOfOneAppOffersItsOwnUnderItsName() async {
        instances[one]!.offers = [offer("garden", "Garden", [water]), offer("notes", "Notes", [water])]
        let center = center(onlyApp: "garden")
        await center.read(one)
        XCTAssertEqual(center.actions().map(\.id), [id()])
        XCTAssertNil(center.actions()[0].subtitle)
        XCTAssertEqual(transport.paths().filter { $0.hasSuffix("ListApps") }, [])
        await assertFails(.gone) { _ = try await center.run(self.id(self.id().name, "notes"), fields: .init(), ask: { _, _ in }) }
        XCTAssertEqual(runs.count, 0)
    }

    /// A build for another App takes the place of the one before, with its
    /// session and what it kept.
    func testTheAppOfOneAppOffersNothingOfTheOneBeforeIt() async {
        instances[one]!.offers = [offer("garden", "Garden", [water])]
        await center(onlyApp: "garden").read(one)
        instances[one]!.refusal = json(503, [String: Any]())
        let next = center(onlyApp: "notes")
        await next.read(one)
        XCTAssertEqual(next.actions(), [])
        XCTAssertEqual(center(onlyApp: "garden").actions().map(\.id), [id()])
    }

    /// Siri forgot what a session that ended offered: it asks again once the
    /// user is back, though the list is as it was.
    func testANewSessionOffersItsUnchangedListAgain() async {
        garden(one)
        let center = center()
        await center.started(one)
        expired.insert(one)
        XCTAssertEqual(center.actions(), [])
        let before = changes
        expired = []
        sessions[one]!.token = "token-2"
        await center.started(one)
        XCTAssertEqual(center.actions().map(\.id), [id()])
        XCTAssertGreaterThan(changes, before)
    }

    /// The shortcut names an App, not an address: that may be another App's
    /// by now.
    func testOpenAppAsksTheInstanceWhereTheAppIs() async throws {
        instances[one]!.apps = [app("garden", "Garden", slug: "todo")]
        let center = center()
        await center.read(one)
        let garden = ShortcutAppID(origin: one, appId: "garden")

        instances[one]!.apps = [app("garden", "Garden", slug: "todo-old"), app("notes", "Notes", slug: "todo")]
        var address = try await center.address(garden)
        XCTAssertEqual(address, "todo-old")

        // An instance that does not answer, or not soon, costs no more than
        // a moment.
        instances[one]!.refusal = json(503, [String: Any]())
        address = try await center.address(garden)
        XCTAssertEqual(address, "todo-old")
        let stranger = ShortcutAppID(origin: one, appId: "stranger")
        await assertFails(.unreachable) { _ = try await center.address(stranger) }
        instances[one]!.refusal = nil
        instances[one]!.apps = [app("garden", "Garden", slug: "todo-new")]
        let gate = DispatchSemaphore(value: 0)
        hold = gate
        Task.detached {
            try? await Task.sleep(nanoseconds: 400_000_000)
            gate.signal()
        }
        address = try await center.address(garden, within: 0.1)
        XCTAssertEqual(address, "todo-old")

        instances[one]!.apps = [app("garden", "Garden", slug: "todo-old", archived: true)]
        let gone = await assertFails(.noApp) { _ = try await center.address(garden) }
        XCTAssertEqual(gone?.app, "Garden")
        instances[one]!.refusal = json(401, ["code": "unauthenticated", "message": "no"])
        await assertFails(.expired) { _ = try await center.address(garden) }
    }

    /// An alarm keeps the address its App had: Open goes there only where
    /// the instance does not say another.
    func testAnAlarmOpensItsAppAndNoOther() async {
        instances[one]!.apps = [app("garden", "Garden", slug: "todo-old"), app("notes", "Notes", slug: "todo")]
        for onlyApp in ["garden", nil] {
            let center = center(onlyApp: onlyApp)
            let garden = ShortcutAppID(origin: one, appId: "garden")
            let slug = { await center.address(ofAlarmOf: garden, at: "todo") }
            var address = await slug()
            XCTAssertEqual(address, "todo-old")
            let gone = await center.address(ofAlarmOf: ShortcutAppID(origin: one, appId: "gone"), at: "todo")
            XCTAssertNil(gone)
            // The app of one App keeps nothing of the others.
            XCTAssertEqual(center.apps().isEmpty, onlyApp != nil)

            // An alarm outlives its session: the shell then says to sign in.
            expired = [one]
            address = await slug()
            XCTAssertEqual(address, "todo")
            expired = []
        }
        instances[one]!.refusal = json(503, [String: Any]())
        let offline = center()
        for (appId, expected) in [("garden", "todo-old"), ("new", "todo")] {
            let address = await offline.address(ofAlarmOf: ShortcutAppID(origin: one, appId: appId), at: "todo")
            XCTAssertEqual(address, expected)
        }
    }

    /// Another launch offers it before the instance answers, for the same
    /// user alone, and no backup has it.
    func testTheListIsKeptForItsAccount() async throws {
        garden(one)
        instances[one]!.apps = [app("garden", "Garden", icon: "/api/app/garden/icon?v=k1")]
        sessions[two] = nil
        await center().renew(within: 20)
        XCTAssertEqual(transport.requests.last?.url.absoluteString, "\(one)/api/app/garden/icon?v=k1&size=128")
        instances[one]!.refusal = json(503, [String: Any]())

        let next = center()
        XCTAssertEqual(next.actions().map(\.id), [id()])
        let folder = root.appendingPathComponent("\(InstanceDirectories.key(one))/u1")
        XCTAssertEqual(
            try folder.appendingPathComponent(AppActionCenter.file).resourceValues(forKeys: [.isExcludedFromBackupKey])
                .isExcludedFromBackup, true)
        sessions[one]!.user = HostUser(id: "u2", name: "Bob", email: "bob@example.com")
        XCTAssertEqual(next.actions(), [])
    }

    func testOnlyAWholeAnswerToTheSameSessionChangesTheList() async {
        garden(one)
        let center = center()
        await center.read(one)
        XCTAssertGreaterThan(changes, 0)
        let before = changes

        instances[one]!.refusal = json(503, [String: Any]())
        await center.read(one)
        XCTAssertEqual(center.actions().count, 1)

        // The session changes hands while the instance answers.
        instances[one]!.refusal = nil
        instances[one]!.offers = []
        instances[one]!.answering = { [self] in
            sessions[one] = ("token-2", HostUser(id: "u1", name: "Ann", email: "ann@example.com"))
        }
        await center.read(one)
        XCTAssertEqual(center.actions().count, 1)
        XCTAssertEqual(changes, before)

        instances[one]!.answering = {}
        await center.read(one)
        XCTAssertEqual(center.actions(), [])
        XCTAssertGreaterThan(changes, before)
    }

    // MARK: - A run

    /// Every question first, then the App once, with what it declares now.
    func testARunAsksForWhatIsMissingAndThenRunsOnce() async throws {
        garden(one)
        let center = center()
        var asked: [String] = []
        let result = try await center.run(id(), fields: .init(text: "x", choice: "Coffee")) { input, fields in
            asked.append(input.question)
            XCTAssertEqual(self.runs.count, 0)
            if input.kind == .number { fields.number = 330 } else { fields.choice = "Tea" }
        }
        XCTAssertEqual(asked, ["How many millilitres?", "Drink"])
        XCTAssertEqual(runs.count, 1)
        XCTAssertEqual(runs[0].origin, one)
        XCTAssertEqual(runs[0].request["name"] as? String, "log-water")
        let values = runs[0].request["values"] as? [String: Any]
        XCTAssertEqual(values?["amount"] as? Double, 330)
        XCTAssertEqual(values?["drink"] as? String, "Tea")
        XCTAssertEqual(result.say, "Logged.")
        XCTAssertEqual(result.value, "Logged.")
        XCTAssertEqual(result.unused, [.text])
    }

    func testTheTimeCountsFromTheLastAnswer() async throws {
        garden(one)
        _ = try await center().run(id(), fields: .init()) { _, fields in
            try await Task.sleep(nanoseconds: 400_000_000)
            fields.number = 1
        }
        XCTAssertGreaterThan(runs[0].limit, HeadlessRuns.timeout - 0.35)
        XCTAssertLessThanOrEqual(runs[0].limit, HeadlessRuns.timeout)
    }

    /// What changed while the user was asked holds for the run.
    func testARunIsCheckedAgainAfterItsQuestions() async {
        for (change, failure) in [
            ({ [self] in instances[one]!.offers = [] }, .gone),
            ({ [self] in sessions[one] = nil }, .signedOut),
            ({ [self] in sessions[one]!.user = HostUser(id: "u2", name: "Bob", email: "bob@example.com") }, .signedOut),
            ({ [self] in expired.insert(one) }, .expired),
        ] as [(() -> Void, AppActionFailure)] {
            garden(one)
            expired = []
            sessions[one] = ("t", HostUser(id: "u1", name: "Ann", email: "ann@example.com"))
            let center = center()
            await assertFails(failure) {
                _ = try await center.run(self.id(), fields: .init()) { _, fields in
                    fields.number = 1
                    change()
                }
            }
        }
        XCTAssertEqual(runs.count, 0)
    }

    /// The session ends, or is another, while the instance says what the App
    /// offers.
    func testARunGoesOnlyWithTheSessionItAskedWith() async throws {
        let ann = HostUser(id: "u1", name: "Ann", email: "ann@example.com")
        let refused = json(401, ["code": "unauthenticated", "message": "no"])
        for (refusal, change, failure) in [
            (nil, { [self] in sessions[one] = nil }, .signedOut),
            (nil, { [self] in expired.insert(one) }, .expired),
            (nil, { [self] in sessions[one] = ("t2", HostUser(id: "u2", name: "Bob", email: "b@example.com")) }, .signedOut),
            (refused, { [self] in sessions[one] = nil }, .signedOut),
        ] as [(HTTPResponse?, () -> Void, AppActionFailure)] {
            garden(one)
            expired = []
            sessions[one] = ("t", ann)
            instances[one]!.refusal = refusal
            instances[one]!.answering = change
            let center = center()
            await assertFails(failure) {
                _ = try await center.run(self.id(), fields: .init(number: 1), ask: { _, _ in })
            }
        }
        XCTAssertEqual(runs.count, 0)

        // The same user, signed in again.
        instances[one]!.refusal = nil
        expired = []
        sessions[one] = ("t", ann)
        instances[one]!.answering = { [self] in sessions[one] = ("t2", ann) }
        _ = try await center().run(id(), fields: .init(number: 1), ask: { _, _ in })
        XCTAssertEqual(runs.count, 1)
    }

    func testTheUserHearsWhyARunFailed() async throws {
        garden(one)
        let center = center()
        await center.refresh()
        let fields = AppAction.Fields(number: 1)
        let run = { @MainActor [self] in _ = try await center.run(id(), fields: fields, ask: { _, _ in }) }
        for (given, failure) in [
            (.timedOut, .tooLong), (.failed, .couldNot),
            (.answered(AppAnswer(ok: false, fields: ["error": ["code": "unknown_action"]]), open: true), .reopen),
            (.refused(PlatformError(code: "permission_denied", message: "")), .gone),
            (.refused(PlatformError(code: "failed_precondition", publicCode: "APP_ARCHIVED", message: "")), .gone),
            (.refused(AppOpenFailure(AppOpenFailure.untrustedPackage, "")), .couldNot),
            (.refused(URLError(.notConnectedToInternet)), .unreachable),
        ] as [(AppRequestOutcome, AppActionFailure)] {
            outcome = given
            let error = await assertFails(failure, run)
            XCTAssertEqual(error?.app, "Garden")
        }
        runs = []
        // A proxy's 404 is no word on the App.
        instances[one]!.refusal = HTTPResponse(status: 404, body: Data("nginx".utf8))
        await assertFails(.unreachable, run)
        XCTAssertEqual(center.actions().count, 1)
        // Its name is known also once it offers nothing.
        instances[one]!.refusal = nil
        instances[one]!.offers = []
        let gone = await assertFails(.gone, run)
        XCTAssertEqual(gone?.app, "Garden")
        XCTAssertEqual(center.actions(), [])
        instances[one]!.refusal = json(401, ["code": "unauthenticated", "message": "no"])
        await assertFails(.expired, run)
        XCTAssertEqual(runs.count, 0)
        await assertFails(.signedOut) { _ = try await center.run(self.id(on: "https://three.example"), fields: fields, ask: { _, _ in }) }
    }

    @discardableResult
    private func assertFails(
        _ failure: AppActionFailure, line: UInt = #line,
        _ run: @MainActor () async throws -> Void
    ) async -> AppActionError? {
        do {
            try await run()
            XCTFail("it ran", line: line)
        } catch let error as AppActionError {
            XCTAssertEqual(error.failure, failure, line: line)
            return error
        } catch { XCTFail("\(error)", line: line) }
        return nil
    }
}
