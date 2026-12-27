import Foundation
import HatchShellCore
import OSLog
import PhotosUI
import UIKit
import WebKit

/// A web App's session, or that of a page of the instance: one web
/// view of its own, signed in with a handoff of its own
/// (`AuthService.CreateHandoff`) and kept on the App's page, or on the
/// instance's pages (`WebSurface`). Its cookies live in a store no other view shares and
/// nothing keeps, so the browser session ends with the view.
@MainActor
final class WebAppRunner: NSObject, ShownRunner, WKNavigationDelegate, WKUIDelegate, DownloadPage {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "apps")
    /// How long signing in and loading the App's page may take.
    nonisolated static let startLimit: TimeInterval = 60
    /// How often the App checks that it is still in the UI, which says
    /// nothing when a link or the user's instance takes it away.
    private static let screenCheck: UInt64 = 500_000_000
    /// How often it checks whether a picker on its way up is there.
    private static let arrivalCheck: UInt64 = 100_000_000

    private let webView: WindowedWebView
    var view: UIView { webView }
    private var policy: WebSurface
    private let handoff: WebHandoff
    private let page: String
    private let startLimit: TimeInterval
    private let end: (String) -> Void
    private let openOutside: (URL) -> Void
    private let openLink: (URL) -> Void
    private let downloads: Downloads
    let userCloses: @MainActor () -> Void
    private var started: CheckedContinuation<Void, Error>?
    private var running = false
    private var stopped = false
    private var observation: NSKeyValueObservation?
    /// The download the view loads as a page (`WebSurface.loadsDownload`).
    private var askedDownload: String?
    /// The load last allowed in the view can only bring a file.
    private var bringsFile = false
    /// The file the view's own load waits for, until the instance answers.
    private var awaited: Downloads.Awaited?
    /// The load `awaited` belongs to.
    private var awaitedLoad: WKNavigation?
    /// The page's `alert`, `confirm` or `prompt` on show, and how it ends
    /// unanswered.
    private var dialog: (alert: UIAlertController, cancel: () -> Void)?
    /// The App was on screen, and what it may have left over the UI was not
    /// taken away since.
    private var mayPick = false

    init(
        origin: String, handoff: WebHandoff, scope: WebSurface.Scope, page: String, end: @escaping (String) -> Void,
        openOutside: @escaping (URL) -> Void, openLink: @escaping (URL) -> Void, downloads: Downloads,
        userCloses: @escaping @MainActor () -> Void = {}, startLimit: TimeInterval = WebAppRunner.startLimit
    ) {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.allowsInlineMediaPlayback = true
        // Every frame loads the instance's own addresses only (`WebSurface`), so
        // there is no site to warn of. WebKit holds a download back until its
        // check of the address ends, which can take minutes, without a word.
        configuration.preferences.isFraudulentWebsiteWarningEnabled = false
        if scope == .pages {
            // WebKit's own name for the app, which this property replaces.
            configuration.applicationNameForUserAgent = "Mobile/15E148 \(InstancePages.userAgentToken)"
        }
        webView = WindowedWebView(frame: .zero, configuration: configuration)
        policy = WebSurface(origin: origin, scope: scope, ticket: handoff.ticket, completionUrl: handoff.completionUrl)
        self.handoff = handoff
        self.page = page
        self.startLimit = startLimit
        self.end = end
        self.openOutside = openOutside
        self.openLink = openLink
        self.downloads = downloads
        self.userCloses = userCloses
        super.init()
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.leavesWindow = { [weak self] window in self?.leavesWindow(window) }
        // Through the App's own pages: the sign-in's are never in the history.
        webView.allowsBackForwardNavigationGestures = true
        observation = webView.observe(\.url, options: [.new]) { [weak self] view, _ in
            let url = view.url
            MainActor.assumeIsolated {
                // A load on its way, or where a redirect leads it: the
                // navigation's decision answers for those, and may leave the
                // page here.
                guard let self, let url, url == self.shownPage else { return }
                self.landed(url.absoluteString)
            }
        }
    }

    /// Signs the view in and loads the App's page; throws `AppOpenFailure`
    /// when it does not get there in time.
    func start() async throws {
        var request = URLRequest(url: handoff.consumeUrl)
        request.httpMethod = "POST"
        request.httpBody = handoff.body
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.setValue(policy.origin, forHTTPHeaderField: "Origin")
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                started = continuation
                webView.load(request)
                watchScreen()
                Task { [weak self, startLimit] in
                    try? await Task.sleep(nanoseconds: UInt64(startLimit * 1_000_000_000))
                    self?.failStart("The App's page did not load in time.")
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.failStart("Cancelled.") }
        }
    }

    private func failStart(_ message: String, code: String = AppOpenFailure.packageUnavailable) {
        guard let started else { return }
        self.started = nil
        Self.log.notice("web App did not open: \(message, privacy: .public)")
        started.resume(throwing: AppOpenFailure(code, message))
    }

    /// The rules refused a load the App's page could not come without.
    private func refusedStart() {
        failStart("The instance led to a page the App may not show.", code: AppOpenFailure.pageRefused)
    }

    private func finishStart() {
        guard let started else { return }
        self.started = nil
        running = true
        started.resume()
    }

    /// The session's browser session ended or its page broke for good.
    private func ended(_ reason: String) {
        if running {
            end(reason)
        } else {
            failStart("The App's page could not sign in.")
        }
    }

    deinit {
        Self.log.debug("web App view released")
    }

    func stop() {
        stopped = true
        endAwaited()
        downloads.left(self)
        failStart("Stopped.")
        cancelDialog()
        observation = nil
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.removeFromSuperview()
    }

    // The App's web player takes the instance's theme itself.
    func theme(_ theme: NativeTheme) {}
    func visibilityChanged(_ visible: Bool) {}
    var isOnScreen: Bool { webView.isOnScreen }

    // MARK: - Navigation

    /// The address of the page in the view: its history's, as the view's own
    /// already names a load that may never arrive.
    private var shownPage: URL? { webView.backForwardList.currentItem?.url }

    /// Does what `decision` says beyond loading; whether the view loads.
    @discardableResult
    private func follow(_ decision: WebSurface.Decision) -> Bool {
        switch decision {
        case .load: return true
        case .block: return false
        case .expired:
            ended(AppSessions.Reason.closed)
            return false
        case .external(let text):
            if policy.leadsAway(isOnScreen: isOnScreen), let url = URL(string: text) { openOutside(url) }
            return false
        case .link(let text):
            if policy.leadsAway(isOnScreen: isOnScreen), let url = URL(string: text) { openLink(url) }
            return false
        case .download: return false  // WebKit's to begin.
        }
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
    ) {
        guard !stopped else { return decisionHandler(.cancel) }
        let url = action.request.url?.absoluteString ?? ""
        if action.targetFrame?.isMainFrame == true {
            askedDownload = nil
            bringsFile = false
        }
        if action.shouldPerformDownload {
            let decision = policy.decideDownload(url)
            // Only the page itself: a frame's download is never the page's load.
            if decision == .download, action.targetFrame?.isMainFrame == true, policy.loadsDownload(url) {
                askedDownload = url
                bringsFile = policy.awaitsFile(url)
                return decisionHandler(.allow)
            }
            follow(decision)
            return decisionHandler(decision == .download ? .download : .cancel)
        }
        // A new window goes to `createWebViewWith`, which decides it.
        guard let frame = action.targetFrame else { return decisionHandler(.allow) }
        let type: WebSurface.NavigationType =
            switch action.navigationType {
            case .linkActivated: .click
            case .formSubmitted: .formSubmit
            case .backForward: .backForward
            case .reload: .reload
            case .formResubmitted: .formResubmit
            default: .other
            }
        let decision = policy.decideLoad(url, isTopFrame: frame.isMainFrame, type: type)
        if policy.refusalEndsOpen(decision, isTopFrame: frame.isMainFrame) {
            refusedStart()
        }
        let follows = follow(decision)
        if follows, frame.isMainFrame { bringsFile = policy.awaitsFile(url) }
        decisionHandler(follows ? .allow : .cancel)
    }

    /// Waits for the file `navigation` brings, if it can only bring one. Not
    /// before WebKit began it: of a load the page gives up until then
    /// (`window.stop()`), WebKit says nothing more.
    private func awaitFile(of navigation: WKNavigation?) {
        endAwaited()
        guard bringsFile, let navigation else { return }
        awaited = downloads.expect(from: policy.origin, for: self) { [weak self] in self?.webView.stopLoading() }
        awaitedLoad = navigation
    }

    private func endAwaited(why: String? = nil) {
        if let awaited { downloads.end(awaited, why: why) }
        awaited = nil
        awaitedLoad = nil
    }

    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
        for action: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if !stopped, let url = action.request.url?.absoluteString, follow(policy.decideNewWindow(url)) {
            webView.load(action.request)
        }
        return nil
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
        decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void
    ) {
        if response.isForMainFrame, !running, let http = response.response as? HTTPURLResponse,
            http.statusCode >= 400
        {
            // Only once signed in is it the page's own answer; an App without its page is still there.
            failStart(
                policy.signedIn ? "The instance answered \(http.statusCode)." : "The view could not sign in.",
                code: policy.signedIn && policy.scope == .pages && http.statusCode == 404
                    ? AppOpenFailure.notFound : AppOpenFailure.packageUnavailable
            )
            return decisionHandler(.cancel)
        }
        let http = response.response as? HTTPURLResponse
        let url = response.response.url?.absoluteString ?? ""
        let asked = response.isForMainFrame && url == askedDownload
        let answer = policy.answer(
            url, isTopFrame: response.isForMainFrame, status: http?.statusCode ?? 0,
            disposition: http?.value(forHTTPHeaderField: "Content-Disposition"),
            type: http?.value(forHTTPHeaderField: "Content-Type"), shows: response.canShowMIMEType,
            asked: asked)
        // A saved file ends the wait once WebKit hands it over (`take`).
        if response.isForMainFrame, answer != .save { endAwaited() }
        switch answer {
        case .show: decisionHandler(.allow)
        case .save: decisionHandler(.download)
        case .drop: decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        downloads.take(download, from: policy.origin, for: self)
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        let awaited = navigationResponse.isForMainFrame ? awaited : nil
        if awaited != nil { (self.awaited, awaitedLoad) = (nil, nil) }
        downloads.take(download, from: policy.origin, for: self, awaited: awaited)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        awaitFile(of: navigation)
    }

    func webView(
        _ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!
    ) {
        // Allowed as one of its own, and never begun again.
        if (awaited != nil) != bringsFile { awaitFile(of: navigation) }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard let url = shownPage?.absoluteString else { return }
        policy.committed(url)
        // The view's address named the page before it was there, and does not
        // change again.
        landed(url)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !stopped, let url = shownPage?.absoluteString else { return }
        if !policy.signedIn {
            // Only the exact completion page proves the cookie was stored.
            guard url == handoff.completionUrl else { return }
            policy.signedIn = true
            // Replaced, so the sign-in pages never enter the history.
            let target = String(data: try! JSONSerialization.data(withJSONObject: [page]), encoding: .utf8)!
            webView.evaluateJavaScript("location.replace(\(target)[0]); true;")
            return
        }
        if policy.isOwnPage(url) {
            policy.ready = true
            finishStart()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(navigation, error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(navigation, error)
    }

    private func failed(_ navigation: WKNavigation?, _ error: Error) {
        let error = error as NSError
        switch WebSurface.LoadError(domain: error.domain, code: error.code) {
        case .replaced:
            // Or the page gave it up (`window.stop()`). The wait of a newer
            // load that began already is its own.
            if let awaitedLoad, awaitedLoad === navigation { endAwaited() }
        case .refused:
            if let awaitedLoad, awaitedLoad === navigation { endAwaited() }
            refusedStart()
        case .failed:
            endAwaited(why: error.localizedDescription)
            failStart(error.localizedDescription)
        }
    }

    // MARK: - The page's dialogs

    /// Shows the App's own dialog over the app, one at a time, while the
    /// App is on screen; a frame of another site, a dialog while one is on
    /// show or one from an App the user does not see (its surface hidden in
    /// the platform UI) gets the answer of one dismissed, and so does one
    /// that waits when the App leaves the UI: over another screen it would
    /// seem to be that screen's.
    private func present(
        _ message: String, frame: WKFrameInfo, field: String?? = nil, confirm: Bool,
        done: @escaping (_ ok: Bool, _ text: String?) -> Void
    ) {
        guard frame.isMainFrame, policy.ownPath(frame.request.url?.absoluteString ?? "") != nil else {
            return done(false, nil)
        }
        guard !stopped, dialog == nil, isOnScreen, let top = webView.window?.topmost
        else { return done(false, nil) }
        let alert = UIAlertController(title: nil, message: String(message.prefix(2000)), preferredStyle: .alert)
        if case .some(let text) = field { alert.addTextField { $0.text = text } }
        // Once: the App can leave while a tapped button's alert still goes.
        var answered = false
        let finish: (Bool) -> Void = { [weak self, weak alert] ok in
            guard !answered else { return }
            answered = true
            self?.dialog = nil
            done(ok, alert?.textFields?.first?.text)
        }
        if confirm { alert.addAction(UIAlertAction(title: HostText.cancel.text(), style: .cancel) { _ in finish(false) }) }
        alert.addAction(UIAlertAction(title: HostText.ok.text(), style: .default) { _ in finish(true) })
        dialog = (alert, { finish(false) })
        top.present(alert, animated: true)
    }

    /// Takes what waits for the user over the UI away once the App is no
    /// longer on its screen.
    private func watchScreen() {
        Task { [weak self] in
            // What was up when a picker was last taken away.
            weak var left: UIViewController?
            while let self, !self.stopped {
                var pause = Self.screenCheck
                if self.isOnScreen {
                    self.mayPick = true
                } else {
                    if self.dialog?.alert.presentedViewController == nil { self.cancelDialog() }
                    let top = self.webView.window?.topmost
                    // One the page asked for before the App left may come up
                    // after it.
                    let isNew = top?.presentingViewController != nil && top !== left
                    if top?.isBeingPresented == true {
                        // UIKit may drop the dismissal of one on its way up.
                        pause = Self.arrivalCheck
                    } else if self.mayPick || isNew {
                        self.mayPick = false
                        left = top
                        self.cancelPicker()
                    }
                }
                try? await Task.sleep(nanoseconds: pause)
            }
        }
    }

    /// Takes the system's picker of an `<input type="file">` away. WebKit
    /// does not say whether one is up, and does this itself as its view
    /// leaves the window: the page gets its `cancel`, and its next picker
    /// opens, which one dismissed from here would prevent. Back in the same
    /// turn, the page hears of nothing else and keeps its place and focus.
    private func cancelPicker() {
        guard webView.window != nil, let surface = webView.superview,
            let place = surface.subviews.firstIndex(of: webView)
        else { return }
        webView.removeFromSuperview()
        surface.insertSubview(webView, at: place)
    }

    /// The view leaves its window with the App's surface, or as the App
    /// ends: WebKit takes the picker away. One still coming up may stay all
    /// the same, and is WebKit's no more: it goes once it is up.
    private func leavesWindow(_ window: UIWindow) {
        guard mayPick || isOnScreen, let picker = window.topmost, picker.isBeingPresented,
            picker is UIDocumentPickerViewController || picker is UIImagePickerController
                || picker is PHPickerViewController,
            // One that saves a download is the user's.
            !((picker as? UIDocumentPickerViewController)?.delegate is Downloads)
        else { return }
        Task {
            while picker.isBeingPresented { try? await Task.sleep(nanoseconds: Self.arrivalCheck) }
            if picker.presentingViewController != nil { picker.dismiss(animated: false) }
        }
    }

    /// Takes the waiting dialog away, answered as one dismissed.
    private func cancelDialog() {
        guard let dialog else { return }
        self.dialog = nil
        dialog.alert.dismiss(animated: false)
        dialog.cancel()
    }

    func webView(
        _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping @MainActor () -> Void
    ) {
        present(message, frame: frame, confirm: false) { _, _ in completionHandler() }
    }

    func webView(
        _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void
    ) {
        present(message, frame: frame, confirm: true) { ok, _ in completionHandler(ok) }
    }

    func webView(
        _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (String?) -> Void
    ) {
        present(prompt, frame: frame, field: .some(defaultText ?? ""), confirm: true) { ok, text in
            completionHandler(ok ? (text ?? "") : nil)
        }
    }

    /// A page's script gets no camera or microphone of its own, as on
    /// Android: only the system's picker takes a photo, when the user asks.
    func webView(
        _ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
        decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void
    ) {
        decisionHandler(.deny)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // The page is blank for good: opening the App again signs in afresh.
        ended(AppSessions.Reason.crashed)
    }

    /// The view is at `url` (a page came, or its own routing changed the
    /// address without a load request): it stays on the view's pages, one the
    /// platform UI has a screen for opens there, and the sign-in page means
    /// the session ended.
    private func landed(_ url: String) {
        guard !stopped, policy.signedIn else { return }
        let decision = policy.decideLanded(url)
        switch decision {
        case .load, .external, .download: break
        case .expired: ended(AppSessions.Reason.closed)
        case .link:
            follow(decision)
            leave()
        case .block: leave()
        }
    }

    /// Leaves a page the view may not show: back to the one before it. An
    /// App's page loads again when there is none; a page of the instance
    /// would only lead on again, so its session ends.
    private func leave() {
        if webView.canGoBack {
            webView.goBack()
        } else if policy.scope == .pages {
            ended(AppSessions.Reason.closed)
        } else {
            let target = String(data: try! JSONSerialization.data(withJSONObject: [page]), encoding: .utf8)!
            webView.evaluateJavaScript("location.replace(\(target)[0]); true;")
        }
    }
}

/// A web view that says when it leaves its window.
private final class WindowedWebView: WKWebView {
    var leavesWindow: ((UIWindow) -> Void)?

    override func willMove(toWindow newWindow: UIWindow?) {
        if let window, newWindow !== window { leavesWindow?(window) }
        super.willMove(toWindow: newWindow)
    }
}

extension UIWindow {
    /// What the user sees on top in this window.
    fileprivate var topmost: UIViewController? {
        var top = rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }
}
