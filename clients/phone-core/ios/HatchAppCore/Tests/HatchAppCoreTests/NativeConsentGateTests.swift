import XCTest

@testable import HatchAppCore

/// The device's consent as an App meets it: through its host calls, by the
/// shared cases (`clients/phone-core/fixtures/native-consent`).
final class NativeConsentGateTests: XCTestCase {
    private final class Handler: NativeCapabilityHandler, @unchecked Sendable {
        var calls = 0
        let methods: Set<String> = ["set", "list"]
        let withoutConsent: Set<String> = ["list"]
        func call(_ method: String, _ args: [String: Any], scope: AppScope) async -> [String: Any] {
            calls += 1
            return ["ok": true]
        }
    }

    private final class Prompt: NativeConsentPrompt, @unchecked Sendable {
        var answer: NativeConsentAnswer?
        var asked: [String] = []
        func ask(
            appName: String, capability: String, scope: [String: [String]], keep: @escaping @Sendable () -> Void
        ) async -> NativeConsentAnswer {
            asked.append("\(appName) \(capability)")
            if answer == .yes { keep() }
            return answer ?? .unanswered
        }
    }

    private func store() -> NativeConsentStore {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("consent-\(UUID().uuidString)")
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        return NativeConsentStore(directory: directory)
    }

    private func bridge(
        _ capability: String, params: [String: [String]] = [:], handler: Handler, consent: NativeConsentGate?
    ) -> HostBridge {
        let grants = NativeGrants(grants: [NativeGrant(capability: capability, params: params)])
        return HostBridge(
            origin: URL(string: "https://hatch.example.test")!,
            scope: AppScope(
                appId: "app1", deploymentId: "dep1", rpcMethods: [:], hasData: false, nativeGrants: grants,
                appName: "Notes")!,
            credential: { "token" }, transport: FakeTransport(), shell: nil, offered: [capability],
            capabilityHandlers: [capability: handler], consent: consent)
    }

    func testTheSharedCases() async throws {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().appendingPathComponent("../../../../fixtures/native-consent/gate.json")
        let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any]
        let cases = try XCTUnwrap(fixture?["cases"] as? [[String: Any]])
        XCTAssertGreaterThan(cases.count, 5)
        let answers: [String: NativeConsentAnswer] = ["yes": .yes, "no": .no, "unanswered": .unanswered]
        let codes: [String: String?] = ["allowed": nil, "refused": "not_consented", "notInFront": "not_in_front"]
        for entry in cases {
            let capability = entry["capability"] as? String ?? "alarm"
            let store = store()
            let handler = Handler()
            let prompt = Prompt()
            var gate = NativeConsentGate(store: store, prompt: prompt)
            for (index, step) in try XCTUnwrap(entry["steps"] as? [[String: Any]]).enumerated() {
                let at = "\(entry["name"] ?? ""), step \(index + 1)"
                if step["newRun"] as? Bool == true { gate = NativeConsentGate(store: store, prompt: prompt) }
                if step["withdraw"] as? Bool == true { try store.revoke(appId: "app1", capability: capability) }
                guard let expected = step["expected"] as? String else { continue }
                prompt.answer = (step["asks"] as? String).flatMap { answers[$0] }
                prompt.asked = []
                let before = handler.calls
                let consent =
                    step["window"] as? Bool == false ? NativeConsentGate(store: store, prompt: NeverAsks()) : gate
                let bridge = bridge(
                    capability, params: step["params"] as? [String: [String]] ?? [:], handler: handler, consent: consent)
                let result = await bridge.call("hatch.native.\(capability).\(step["method"] as? String ?? "set")", nil)
                let code = try XCTUnwrap(codes[expected], at)
                XCTAssertEqual(result["code"] as? String, code, at)
                XCTAssertEqual(handler.calls - before, code == nil ? 1 : 0, at)
                XCTAssertEqual(prompt.asked, prompt.answer == nil ? [] : ["Notes \(capability)"], at)
            }
        }
    }

    func testAShellThatCannotAskRefuses() async {
        let handler = Handler()
        let result = await bridge("alarm", handler: handler, consent: nil).call("hatch.native.alarm.set", nil)
        XCTAssertEqual(result["code"] as? String, "not_consented")
        XCTAssertEqual(handler.calls, 0)
    }

    func testAllowCountsOnlyAfterTheQuestionWasInFrontWithoutABreak() {
        /// When Allow first counts, of looks eight times a second, `skipped` left out.
        func allowed(coveredAt covered: Set<Int> = [], skipped: Range<Int> = 0..<0) -> [Int] {
            var sight = NativeConsentSight()
            return (0..<40).filter { step in
                !skipped.contains(step) && sight.look(inFront: !covered.contains(step), now: 100 + Double(step) / 8)
            }
        }
        XCTAssertEqual(allowed(), Array(8..<40))
        XCTAssertEqual(allowed(coveredAt: [7]), Array(16..<40), "from anew")
        XCTAssertEqual(allowed(coveredAt: [15]), Array(8..<15) + Array(24..<40), "also once it counted")
        XCTAssertEqual(allowed(coveredAt: Set(0..<40)), [])
        // The app stood still: what was in front then, nobody saw.
        XCTAssertEqual(allowed(skipped: 5..<15), Array(23..<40))
        XCTAssertEqual(allowed(skipped: 5..<7), Array(8..<40), "a late look is none")
    }

    /// Answers when the test says so.
    private actor SlowPrompt: NativeConsentPrompt {
        private(set) var asked = 0
        private var waiting: CheckedContinuation<NativeConsentAnswer, Never>?
        func ask(
            appName: String, capability: String, scope: [String: [String]], keep: @escaping @Sendable () -> Void
        ) async -> NativeConsentAnswer {
            asked += 1
            return await withCheckedContinuation { waiting = $0 }
        }
        func answer(_ answer: NativeConsentAnswer) {
            waiting?.resume(returning: answer)
            waiting = nil
        }
    }

    func testCallsMadeWhileTheUserDecidesShareTheAnswer() async throws {
        for (given, expected) in [(NativeConsentAnswer.no, NativeConsentDecision.refused), (.unanswered, .notInFront)] {
            let prompt = SlowPrompt()
            let gate = NativeConsentGate(store: store(), prompt: prompt)
            let calls = (0..<3).map { _ in
                Task { await gate.decide(appId: "app1", appName: "Notes", capability: "alarm", params: [:]) }
            }
            while await prompt.asked == 0 { await Task.yield() }
            try await Task.sleep(nanoseconds: 50_000_000)
            // Each question asked meanwhile, so that none keeps the test waiting.
            let answering = Task {
                while !Task.isCancelled {
                    await prompt.answer(given)
                    await Task.yield()
                }
            }
            for call in calls {
                let decision = await call.value
                XCTAssertEqual(decision, expected)
            }
            answering.cancel()
            let asked = await prompt.asked
            XCTAssertEqual(asked, 1)
        }
    }

    /// A question that went away unanswered is not a no: the next call asks.
    func testACallAfterAnUnansweredQuestionAsks() async {
        let prompt = Prompt()
        let gate = NativeConsentGate(store: store(), prompt: prompt)
        for (answer, expected) in [(NativeConsentAnswer.unanswered, NativeConsentDecision.notInFront), (.yes, .allowed)] {
            prompt.answer = answer
            let decision = await gate.decide(appId: "app1", appName: "Notes", capability: "alarm", params: [:])
            XCTAssertEqual(decision, expected)
        }
        XCTAssertEqual(prompt.asked.count, 2)
    }

    // The file

    private func directory() -> URL {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("consent-\(UUID().uuidString)")
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        return directory
    }

    /// A file that is there and cannot be read now says nothing: not that
    /// there is no consent, and nothing may be written over it.
    func testConsentsThatCannotBeReadAreNotNone() throws {
        let directory = directory()
        let file = directory.appendingPathComponent(NativeConsentStore.fileName)
        let store = NativeConsentStore(directory: directory)
        XCTAssertEqual(try store.entries(), [])
        try store.record(appId: "app1", capability: "alarm", scope: [:])
        let before = try Data(contentsOf: file)
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: file.path)
        XCTAssertThrowsError(try store.entries())
        XCTAssertThrowsError(try store.record(appId: "app2", capability: "alarm", scope: [:]))
        XCTAssertThrowsError(try store.revoke(appId: "app1", capability: "alarm"))
        XCTAssertThrowsError(try store.revokeApp("app1"))
        XCTAssertFalse(store.isConsented(appId: "app1", capability: "alarm", scope: [:]))
        XCTAssertNil(store.stands(appId: "app1", capability: "alarm", scope: [:]))
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        XCTAssertEqual(try Data(contentsOf: file), before)
        XCTAssertEqual(store.stands(appId: "app1", capability: "alarm", scope: [:]), true)
        XCTAssertEqual(store.stands(appId: "app2", capability: "alarm", scope: [:]), false)
    }

    /// A damaged file does not say whether a consent ended either, but the
    /// user's next yes starts it anew.
    func testADamagedFileStartsAnewWithTheNextYes() throws {
        let directory = directory()
        let store = NativeConsentStore(directory: directory)
        try store.record(appId: "app1", capability: "alarm", scope: [:])
        try Data("{".utf8).write(to: directory.appendingPathComponent(NativeConsentStore.fileName))
        XCTAssertThrowsError(try store.entries())
        XCTAssertThrowsError(try store.revoke(appId: "app1", capability: "alarm"))
        XCTAssertNil(store.stands(appId: "app1", capability: "alarm", scope: [:]))
        try store.record(appId: "app2", capability: "alarm", scope: [:])
        XCTAssertEqual(try store.entries().map(\.appId), ["app2"])
    }

    /// One that is gone needs no write, which might fail; and a time the
    /// file does not say is not made up.
    func testRevokingWhatIsGoneAndAConsentWithoutATime() throws {
        let directory = directory()
        let store = NativeConsentStore(directory: directory)
        try store.revoke(appId: "app1", capability: "alarm")
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data(#"{"app1":{"alarm":{"params":{}}}}"#.utf8)
            .write(to: directory.appendingPathComponent(NativeConsentStore.fileName))
        XCTAssertNil(try XCTUnwrap(store.entries().first).at)
    }

    /// A newer platform grants a type this client has no name for: the
    /// question cannot name it, so a yes must not cover it.
    func testAYesCoversOnlyTheHealthTypesThisClientKnows() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("consent-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = NativeConsentStore(directory: directory)
        let gate = NativeConsentGate(store: store, prompt: SaysYes())
        let params = ["read": ["steps", "aura"], "write": ["weight", "exercise-minutes"]]
        let decision = await gate.decide(appId: "app1", appName: "Garden", capability: "health", params: params)
        XCTAssertEqual(decision, .allowed)
        XCTAssertEqual(try store.entries().map(\.params), [["read": ["steps"], "write": ["weight"]]])
        // As a client that knows it would ask.
        XCTAssertFalse(store.isConsented(appId: "app1", capability: "health", scope: ["read": ["steps", "aura"]]))
    }
}

private struct SaysYes: NativeConsentPrompt {
    func ask(
        appName: String, capability: String, scope: [String: [String]], keep: @escaping @Sendable () -> Void
    ) async -> NativeConsentAnswer {
        keep()
        return .yes
    }
}
