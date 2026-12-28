import HatchAppCore
import HatchShellCore
import UIKit

/// Asks the device's user whether an App may use a sensitive capability
/// (`docs/app-native-runtime.md`, "Device consent"): in the host's own
/// dialog, which names the App, over the App they look at, one at a time.
/// An answer counts only once the dialog was in front for a while without a
/// break (`NativeConsentSight`); until then both buttons are off.
@MainActor
final class ConsentQuestions {
    /// The questions of one run of an App of `origin`.
    @MainActor
    final class Run: NativeConsentPrompt {
        private weak var questions: ConsentQuestions?
        let origin: String
        /// Whether the user looks at the App; set once it runs.
        var onScreen: () -> Bool = { false }
        /// Whether the App may still have what the question asks for.
        var stands: () -> Bool = { true }
        private(set) var ended = false
        /// Whether a question may show now.
        var mayAsk: Bool { onScreen() && UIApplication.shared.applicationState == .active }

        fileprivate init(_ questions: ConsentQuestions, origin: String) {
            self.questions = questions
            self.origin = origin
        }

        func ask(
            appName: String, capability: String, scope: [String: [String]], keep: @escaping @Sendable () -> Void
        ) async -> NativeConsentAnswer {
            guard !ended, let questions else { return .unanswered }
            return await questions.ask(self, appName: appName, capability: capability, scope: scope, keep: keep)
        }

        /// The App ended: its question goes unanswered, before anything
        /// else happens to what the device keeps of it.
        func end() {
            ended = true
            questions?.close(self)
        }
    }

    private struct Question {
        let run: Run
        let alert: UIAlertController
        /// What the dialog lies over, once it shows.
        weak var under: UIViewController?
        let answer: CheckedContinuation<NativeConsentAnswer, Never>
    }

    /// Where dialogs go now, nil when none can show.
    private let presenter: () -> UIViewController?
    /// How many instances are kept: with more than one the dialog names the
    /// App's.
    private let instances: () -> Int
    /// What rings the alarms: the name this app goes by.
    private let appName: String
    private var open: Question?
    private var looks: Timer?
    private var sight = NativeConsentSight()
    /// Since when no look found the dialog there.
    private var gone: TimeInterval?
    /// Where the last look would have shown it.
    private weak var next: UIViewController?
    /// How long a question waits for a screen that stays.
    private static let patience: TimeInterval = 3

    init(presenter: @escaping () -> UIViewController?, instances: @escaping () -> Int, appName: String) {
        self.presenter = presenter
        self.instances = instances
        self.appName = appName
    }

    func run(_ origin: String) -> Run { Run(self, origin: origin) }

    /// The account of `origin` is going: nothing is kept for it any more.
    func end(_ origin: String) {
        if let open, open.run.origin == origin { open.run.end() }
    }

    private func ask(
        _ run: Run, appName: String, capability: String, scope: [String: [String]], keep: @escaping @Sendable () -> Void
    ) async -> NativeConsentAnswer {
        guard open == nil, run.mayAsk, let words = words(capability, scope)
        else { return .unanswered }
        let plain = AppName.plain(appName)
        let appName = plain.isEmpty ? HostText.consentThisApp.text() : plain
        var message = words.message
        if instances() > 1 {
            message += "\n\n" + HostText.consentInstance.text(appName, ShellController.name(run.origin))
        }
        let alert = UIAlertController(title: words.title.text(appName), message: message, preferredStyle: .alert)
        return await withCheckedContinuation { answer in
            alert.addAction(
                UIAlertAction(title: HostText.consentNo.text(), style: .cancel) { [weak self] _ in
                    self?.finish(alert, .no)
                })
            alert.addAction(
                UIAlertAction(title: HostText.consentYes.text(), style: .default) { [weak self] _ in
                    self?.finish(alert, .yes, keep)
                })
            open = Question(run: run, alert: alert, answer: answer)
            gone = nil
            next = nil
            // Also while the user scrolls or holds something.
            let looks = Timer(timeInterval: NativeConsentSight.every, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.look() }
            }
            RunLoop.main.add(looks, forMode: .common)
            self.looks = looks
            look()
        }
    }

    private func words(_ capability: String, _ scope: [String: [String]]) -> (title: HostText, message: String)? {
        switch capability {
        case Alarm.capability: return (.consentAlarmTitle, HostText.consentAlarm.text(appName))
        case Health.capability:
            let lines = [("read", HostText.consentHealthRead), ("write", .consentHealthWrite)].compactMap {
                param, line -> String? in
                let types = HealthType.named(scope[param] ?? [])
                return types.isEmpty ? nil : line.text(HostText.list(types.map(HostText.name)))
            }
            return lines.isEmpty ? nil : (.consentHealthTitle, lines.joined(separator: "\n\n"))
        case DeviceHttp.capability:
            return scope["access"]?.contains(DeviceHttp.Access.open.rawValue) == true
                ? (.consentServerOpenTitle, HostText.consentServerOpen.text())
                : (.consentServerTitle, HostText.consentServer.text())
        default: return nil
        }
    }

    private func look() {
        guard let open else { return }
        let alert = open.alert
        // The user left the App, or its grant ended.
        guard open.run.onScreen(), open.run.stands(), UIApplication.shared.applicationState != .background else { return close(open.run) }
        // UIKit says which button was pressed once the dialog went away. Where
        // none was, something else took it.
        guard !alert.isBeingDismissed else { return }
        let now = ProcessInfo.processInfo.systemUptime
        guard alert.presentingViewController != nil else { return show(open, now) }
        gone = nil
        let counts = sight.look(inFront: Self.isInFront(alert), now: now)
        for action in alert.actions { action.isEnabled = counts }
    }

    /// Shows the dialog over what the user sees, once that stays: the App may
    /// close a sheet or an alert of its own in the press that asks, and UIKit
    /// drops a dialog over one that goes, or takes it along.
    private func show(_ question: Question, _ now: TimeInterval) {
        let since = gone ?? now
        gone = since
        if let under = question.under, !Self.isGoing(under) {
            // The dialog alone went: the handler of the button that was
            // pressed runs before the next look.
            if since != now { close(question.run) }
            return
        }
        guard now - since < Self.patience else { return close(question.run) }
        let top = presenter()
        defer { next = top }
        // The same twice: a sheet closed by this press may be about to go.
        guard let top, top === next, !Self.isGoing(top), !top.isBeingPresented, !(top is UIAlertController) else {
            return
        }
        for action in question.alert.actions { action.isEnabled = false }
        sight = NativeConsentSight()
        top.present(question.alert, animated: true)
        if question.alert.presentingViewController != nil { open?.under = top }
    }

    private static func isGoing(_ controller: UIViewController) -> Bool {
        controller.isBeingDismissed || controller.viewIfLoaded?.window == nil
    }

    /// Whether a tap anywhere on the dialog reaches it: nothing is presented
    /// over it, and no window lies above it there.
    static func isInFront(_ alert: UIAlertController) -> Bool {
        guard UIApplication.shared.applicationState == .active, !alert.isBeingPresented,
            alert.presentedViewController == nil, let window = alert.view.window, let scene = window.windowScene
        else { return false }
        let box = alert.view.convert(alert.view.bounds, to: window)
        let inner = box.insetBy(dx: box.width / 8, dy: box.height / 8)
        let points = [
            CGPoint(x: box.midX, y: box.midY),
            CGPoint(x: inner.minX, y: inner.minY), CGPoint(x: inner.maxX, y: inner.minY),
            CGPoint(x: inner.minX, y: inner.maxY), CGPoint(x: inner.maxX, y: inner.maxY),
        ]
        // Back to front, as UIKit lists them for one level.
        let windows = scene.windows.filter { !$0.isHidden && $0.alpha > 0.01 }.enumerated()
            .sorted { ($0.element.windowLevel.rawValue, $0.offset) < ($1.element.windowLevel.rawValue, $1.offset) }
            .map(\.element)
        return points.allSatisfy { point in
            for candidate in windows.reversed() {
                guard let hit = candidate.hitTest(candidate.convert(point, from: window), with: nil) else { continue }
                return hit.isDescendant(of: alert.view)
            }
            return false
        }
    }

    private func finish(_ alert: UIAlertController, _ answer: NativeConsentAnswer, _ keep: () -> Void = {}) {
        // Not the one closed meanwhile, whose buttons may still be tapped.
        guard let open, open.alert === alert else { return }
        self.open = nil
        looks?.invalidate()
        looks = nil
        if answer == .yes { keep() }
        open.answer.resume(returning: answer)
    }

    private func close(_ run: Run) {
        guard let open, open.run === run else { return }
        finish(open.alert, .unanswered)
        open.alert.presentingViewController?.dismiss(animated: false)
    }
}
