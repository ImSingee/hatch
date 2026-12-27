import HatchAppCore
import XCTest

@testable import Hatch

/// The host's question to the device's user, as a dialog in a window.
@MainActor
final class ConsentQuestionsTests: XCTestCase {
    private var window: UIWindow!
    private var questions: ConsentQuestions!
    private var run: ConsentQuestions.Run!
    private var onScreen = true
    private var answer: NativeConsentAnswer?

    override func setUp() async throws {
        try await waitUntil { UIApplication.shared.applicationState == .active }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        window.windowLevel = .normal + 1
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
        questions = ConsentQuestions(
            presenter: { [unowned self] in top(window.rootViewController!) }, instances: { 2 }, appName: "Tea timer")
        run = questions.run("https://hatch.example.test")
        run.onScreen = { [unowned self] in onScreen }
    }

    override func tearDown() async throws {
        run.end()
        window.isHidden = true
        window = nil
    }

    private func top(_ controller: UIViewController) -> UIViewController {
        controller.presentedViewController.map(top) ?? controller
    }

    private var alert: UIAlertController? { window.rootViewController?.presentedViewController as? UIAlertController }
    private var allowed: Bool { alert?.actions.last?.isEnabled == true }
    /// Whether an answer counts: Don't Allow no sooner than Allow.
    private var refusable: Bool { alert?.actions.first?.isEnabled == true }

    private func ask(_ capability: String = "alarm", _ scope: [String: [String]] = [:]) async throws {
        Task {
            answer = await run.ask(appName: "Notes", capability: capability, scope: scope, keep: {})
        }
        try await waitUntil { alert != nil }
    }

    /// The App shows a dialog of its own just as the user reaches for Allow,
    /// or lies in a window above it: each time the user has to see the
    /// question again for a while first.
    func testAllowWaitsUntilTheQuestionWasInFrontForAWhile() async throws {
        try await ask()
        XCTAssertEqual(alert?.title?.contains("Notes"), true)
        XCTAssertEqual(alert?.message?.contains("hatch.example.test"), true)
        XCTAssertEqual(alert?.message?.contains("while Tea timer is closed"), true)
        XCTAssertFalse(allowed)
        XCTAssertFalse(refusable)
        var shown = ProcessInfo.processInfo.systemUptime
        try await waitUntil { allowed }
        XCTAssertTrue(allowed)
        XCTAssertTrue(refusable)
        XCTAssertGreaterThanOrEqual(ProcessInfo.processInfo.systemUptime - shown, NativeConsentSight.needed)

        alert?.present(UIAlertController(title: "Over it", message: nil, preferredStyle: .alert), animated: false)
        try await waitUntil { !allowed }
        XCTAssertFalse(allowed)
        XCTAssertFalse(refusable)
        try await Task.sleep(nanoseconds: 1_500_000_000)
        XCTAssertFalse(allowed, "as long as it is covered")
        alert?.dismiss(animated: false)
        shown = ProcessInfo.processInfo.systemUptime
        try await waitUntil { allowed }
        XCTAssertGreaterThanOrEqual(ProcessInfo.processInfo.systemUptime - shown, NativeConsentSight.needed)

        let over = UIWindow(windowScene: window.windowScene!)
        over.windowLevel = .alert + 1
        over.rootViewController = UIViewController()
        over.isHidden = false
        try await waitUntil { !allowed }
        XCTAssertFalse(allowed)
        over.isHidden = true
        try await waitUntil { allowed }
        XCTAssertTrue(allowed)
        XCTAssertNil(answer)
    }

    func testTheQuestionNamesTheHealthDataItIsAbout() async throws {
        HostText.language = "en"
        defer { HostText.language = nil }
        try await ask("health", ["read": ["steps", "sleep"], "write": ["weight"]])
        let message = try XCTUnwrap(alert?.message)
        XCTAssertTrue(message.contains("It can read: Steps and Sleep."), message)
        XCTAssertTrue(message.contains("It can add entries: Weight."), message)
        XCTAssertTrue(message.contains("hatch.example.test"), message)
    }

    /// UIKit takes the dialog away first, and says which button it was after.
    private func press(_ action: UIAlertAction) throws {
        typealias Handler = @convention(block) (UIAlertAction) -> Void
        let handler = unsafeBitCast(try XCTUnwrap(action.value(forKey: "handler") as AnyObject), to: Handler.self)
        alert?.dismiss(animated: true) { handler(action) }
    }

    func testAPressedButtonIsTheAnswerWhileTheDialogGoes() async throws {
        try await ask()
        try press(XCTUnwrap(alert?.actions.first))
        try await waitUntil { answer != nil }
        XCTAssertEqual(answer, .no)
        try await waitUntil { alert == nil }
        answer = nil
        try await ask()
        try await waitUntil { allowed }
        try press(XCTUnwrap(alert?.actions.last))
        try await waitUntil { answer != nil }
        XCTAssertEqual(answer, .yes)
        // Taken away by something else.
        try await waitUntil { alert == nil }
        answer = nil
        try await ask()
        alert?.dismiss(animated: true)
        try await waitUntil { answer != nil }
        XCTAssertEqual(answer, .unanswered)
    }

    /// The App closes a sheet of its own in the press that needs the user's
    /// word: before the call, or just after it.
    func testTheQuestionOutlivesASheetThatGoesAsItIsAsked() async throws {
        for sheetFirst in [true, false] {
            let sheet = UIViewController()
            window.rootViewController?.present(sheet, animated: false)
            try await waitUntil { sheet.view.window != nil && !sheet.isBeingPresented }
            answer = nil
            func close() { window.rootViewController?.dismiss(animated: true) }
            if sheetFirst { close() }
            Task { answer = await run.ask(appName: "Notes", capability: "alarm", scope: [:], keep: {}) }
            if !sheetFirst {
                await Task.yield()
                close()
            }
            try await waitUntil { allowed || answer != nil }
            XCTAssertNil(answer, "sheet first: \(sheetFirst)")
            XCTAssertNil(sheet.viewIfLoaded?.window)
            XCTAssertTrue(allowed, "sheet first: \(sheetFirst)")
            if alert != nil { try press(XCTUnwrap(alert?.actions.first)) }
            try await waitUntil { answer != nil && alert == nil }
            XCTAssertEqual(answer, .no, "sheet first: \(sheetFirst)")
        }
    }

    func testTheQuestionClosesUnansweredWhenItsAppLeavesTheScreen() async throws {
        try await ask()
        onScreen = false
        try await waitUntil { answer != nil && alert == nil }
        XCTAssertEqual(answer, .unanswered)
        XCTAssertNil(alert)
        onScreen = true
        answer = nil
        try await ask()
        run.end()
        try await waitUntil { answer != nil && alert == nil }
        XCTAssertEqual(answer, .unanswered)
    }

    /// The grant ended while it was open: there is nothing left to allow.
    func testTheQuestionGoesWithWhatItAsksFor() async throws {
        var stands = true
        run.stands = { stands }
        try await ask("device-http", ["access": ["link", "open"]])
        let everyone = alert?.title
        XCTAssertEqual(everyone?.contains("Notes"), true)
        stands = false
        try await waitUntil { answer != nil && alert == nil }
        guard case .unanswered? = answer else { return XCTFail("\(String(describing: answer))") }
        answer = nil
        stands = true
        try await ask("device-http", ["access": ["link"]])
        XCTAssertNotEqual(alert?.title, everyone)
    }

    /// Before what the account's Apps saved goes: a yes would be kept for an
    /// account that is gone.
    func testASignOutEndsItsOwnInstancesQuestion() async throws {
        try await ask()
        questions.end("https://other.example.test")
        XCTAssertNil(answer)
        XCTAssertNotNil(alert)
        questions.end("https://hatch.example.test")
        try await waitUntil { answer != nil && alert == nil }
        XCTAssertEqual(answer, .unanswered)
        answer = nil
        Task { answer = await run.ask(appName: "Notes", capability: "alarm", scope: [:], keep: {}) }
        try await waitUntil { answer != nil }
        XCTAssertEqual(answer, .unanswered, "the run asks no more")
    }
}
