import HatchShellCore
import OSLog
import UIKit
import WebKit

/// The page that starts a download. One it starts while the user does not
/// see it runs, but waits to be shown until they do, or goes with the page.
@MainActor
protocol DownloadPage: AnyObject {
    var isOnScreen: Bool { get }
}

/// The files the user downloads (`docs/platform-ui-host.md`, "Downloads"):
/// the instance's, which this fetches itself with the session, those a web App
/// or a page starts, which WebKit fetches, and those a native App saves, which
/// `AppDevice` fetches. Each is written to a
/// directory of the app's own first; once it is whole, the system asks the
/// user where it goes. A download that takes longer shows that it runs, and
/// one that failed says why.
@MainActor
final class Downloads: NSObject, WKDownloadDelegate, UIDocumentPickerDelegate {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "downloads")
    /// How many files of one page, or of the UI, may be on their way at once:
    /// none can fill the device.
    private static let most = 20
    /// How long a download runs before it shows.
    nonisolated static let quiet: UInt64 = 700_000_000
    /// How often it looks what is on screen, while something waits for that.
    nonisolated private static let interval: UInt64 = 300_000_000

    /// One download, under way or waiting for the user to save it.
    @MainActor fileprivate final class Item: OutgoingFile {
        let origin: String
        /// Started it, if one did; gone once its App closed.
        weak var page: DownloadPage?
        /// The platform UI's own, and no page's.
        let isUI: Bool
        /// The page has not been on screen since; for one that is handed over
        /// (`hand`), it is not on screen now.
        var hidden: Bool
        var isHanded = false
        /// Holds the file alone, so it keeps its own name.
        let directory: URL
        var file: URL?
        var stop: () -> Void = {}
        /// Hears once whether the user saved it.
        var saved: ((Bool) -> Void)?
        init(origin: String, page: DownloadPage?, directory: URL) {
            self.origin = origin
            self.page = page
            isUI = page == nil
            hidden = page?.isOnScreen == false
            self.directory = directory
        }
    }

    let staging: URL
    private let screen: () -> UIViewController
    private lazy var session = URLSession(configuration: Self.configuration, delegate: fetches, delegateQueue: nil)
    private let fetches = Fetches()
    private var running: [Item] = []
    private var ready: [Item] = []
    /// How many files came that the user is not asked about yet.
    var waiting: Int { ready.count }
    /// WebKit's downloads under way.
    private var web: [ObjectIdentifier: Item] = [:]
    /// The files the system's picker saves now.
    private var saving: (picker: UIDocumentPickerViewController, items: [Item])?
    private var progress: UIAlertController?
    /// What to tell of the downloads a page started while hidden: one failure
    /// each, once it shows.
    private var untold: [ObjectIdentifier: (page: DownloadPage, name: String?, why: String)] = [:]
    /// The pages whose user was told that no more downloads start, and that
    /// began none since.
    private var saidFull: Set<ObjectIdentifier> = []
    /// Another look at what is on screen is on its way.
    private var looking = false

    /// `screen` is what a dialog shows over.
    init(staging: URL, screen: @escaping () -> UIViewController) {
        self.staging = staging
        self.screen = screen
        super.init()
        // What a run that stopped left.
        try? FileManager.default.removeItem(at: staging)
    }

    private static var configuration: URLSessionConfiguration {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        // The instance packs an App's archive before it answers.
        configuration.timeoutIntervalForRequest = 150
        return configuration
    }

    // MARK: - The instance's files

    /// Fetches `url`, a file of `origin` (`DownloadFile.address`), with the
    /// session's `token`; `refused` runs when the instance took it no more.
    /// False when it does not start: too many are under way.
    func fetch(_ url: URL, from origin: String, token: String, refused: @escaping () -> Void) -> Bool {
        guard let item = begin(origin, for: nil) else { return false }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let task = session.downloadTask(with: request)
        item.stop = { task.cancel() }
        fetches.begin(task, directory: item.directory) { [weak self] outcome in
            guard let self, self.running.contains(where: { $0 === item }) else { return }
            switch outcome {
            case .success(let file): self.finished(item, file)
            case .failure(let failure):
                self.failed(item, failure.name, failure.why ?? HostText.downloadRefused.text(failure.status))
                if failure.status == 401 { refused() }
            }
        }
        task.resume()
        return true
    }

    // MARK: - What a page downloads

    /// A file a page asked for by a load, which WebKit takes for a page
    /// until the instance answers.
    struct Awaited { fileprivate let item: Item }

    /// Shows `page`'s load of a file from `origin` as a download that runs;
    /// `stop` ends the load. Nil when no more may run: the answer decides then.
    func expect(from origin: String, for page: DownloadPage, stop: @escaping () -> Void) -> Awaited? {
        guard let item = begin(origin, for: page) else { return nil }
        item.stop = stop
        return Awaited(item: item)
    }

    /// The load ended without a file, for the reason `why` if it failed.
    func end(_ awaited: Awaited, why: String? = nil) {
        let item = awaited.item
        guard running.contains(where: { $0 === item }) else { return }
        item.stop = {}
        if let why { return failed(item, nil, why) }
        discard([item])
        settle()
    }

    /// Takes over what WebKit downloads for `page`, of `origin`: the file it
    /// waited for (`awaited`), unless the user gave that up.
    func take(_ download: WKDownload, from origin: String, for page: DownloadPage, awaited: Awaited? = nil) {
        if let awaited, !running.contains(where: { $0 === awaited.item }) { return download.cancel() }
        guard let item = awaited?.item ?? begin(origin, for: page) else { return download.cancel() }
        // WebKit says nothing more of one that was canceled.
        item.stop = { [weak self] in
            _ = self?.ended(download)
            download.cancel()
        }
        web[ObjectIdentifier(download)] = item
        download.delegate = self
        kept[ObjectIdentifier(download)] = download
    }
    /// WebKit holds a download no longer than its view.
    private(set) var kept: [ObjectIdentifier: WKDownload] = [:]

    private func ended(_ download: WKDownload) -> Item? {
        kept[ObjectIdentifier(download)] = nil
        return web.removeValue(forKey: ObjectIdentifier(download)).flatMap { item in
            running.contains { $0 === item } ? item : nil
        }
    }

    func download(
        _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
        completionHandler: @escaping @MainActor (URL?) -> Void
    ) {
        guard let item = web[ObjectIdentifier(download)] else { return completionHandler(nil) }
        let name = DownloadFile.name(suggestedFilename)
        if let status = (response as? HTTPURLResponse)?.statusCode, status >= 400 {
            _ = ended(download)
            failed(item, nil, HostText.downloadRefused.text(status))
            return completionHandler(nil)
        }
        let file = item.directory.appendingPathComponent(name)
        item.file = file
        completionHandler(file)
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let item = ended(download), let file = item.file { finished(item, file) }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let item = ended(download) { failed(item, item.file?.lastPathComponent, error.localizedDescription) }
    }

    // MARK: - What a native App saves

    /// A file `page`, an App of `origin`, has on its way; `stop` runs when the
    /// user stops it. The App hears of it and tells its user itself.
    func hand(from origin: String, for page: DownloadPage, stop: @escaping () -> Void) -> (any OutgoingFile)? {
        let item = begin(origin, for: page)
        item?.stop = stop
        item?.isHanded = true
        return item
    }

    /// Asks the user where `file` goes; whether they saved it.
    func save(_ outgoing: any OutgoingFile, _ file: URL) async -> Bool {
        guard let item = outgoing as? Item, running.contains(where: { $0 === item }) else { return false }
        return await withCheckedContinuation { answer in
            item.saved = { answer.resume(returning: $0) }
            finished(item, file)
        }
    }

    /// Nothing comes of it, unless the user is asked already.
    func drop(_ outgoing: any OutgoingFile) {
        if let saving, saving.items.contains(where: { $0 === outgoing }) { takeBack() }
        guard let item = (running + ready).first(where: { $0 === outgoing }) else { return }
        item.stop = {}
        discard([item])
        settle()
    }

    // MARK: - Under way

    private func begin(_ origin: String, for page: DownloadPage?) -> Item? {
        let held = (running + ready + (saving?.items ?? [])).filter { $0.page === page && $0.isUI == (page == nil) }.count
        guard held < Self.most else {
            Self.log.error("a download did not start: \(held) held")
            if let page, saidFull.insert(ObjectIdentifier(page)).inserted {
                tell(page, hidden: !page.isOnScreen, nil, HostText.downloadsFull.text())
            }
            return nil
        }
        if let page { saidFull.remove(ObjectIdentifier(page)) }
        let directory = staging.appendingPathComponent(UUID().uuidString, isDirectory: true)
        // Without it, the download fails as its file comes, and says why.
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let item = Item(origin: origin, page: page, directory: directory)
        running.append(item)
        lookLater()
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: Self.quiet)
            guard let self, self.running.contains(where: { $0 === item }) else { return }
            self.look()
            self.showProgress()
            self.lookLater()
        }
        return item
    }

    private func finished(_ item: Item, _ file: URL) {
        running.removeAll { $0 === item }
        item.file = file
        ready.append(item)
        settle()
    }

    private func failed(_ item: Item, _ name: String?, _ why: String) {
        Self.log.notice("a download failed: \(why, privacy: .public)")
        discard([item])
        settle()
        tell(item.page, hidden: item.hidden, name, why)
    }

    private func tell(_ page: DownloadPage?, hidden: Bool, _ name: String?, _ why: String) {
        if hidden, let page {
            untold[ObjectIdentifier(page)] = untold[ObjectIdentifier(page)] ?? (page, name, why)
            return lookLater()
        }
        let alert = UIAlertController(
            title: name.map { HostText.couldNotDownloadNamed.text($0) } ?? HostText.couldNotDownload.text(),
            message: why, preferredStyle: .alert)
        alert.addAction(
            UIAlertAction(title: HostText.ok.text(), style: .default) { [weak self] _ in
                DispatchQueue.main.async { self?.settle() }
            })
        present(alert) { true }
    }

    /// Stops what is on its way from `origin`: the user left it.
    func stopAll(from origin: String) {
        let theirs = { (item: Item) in item.origin == origin }
        if let saving, saving.items.contains(where: theirs) {
            self.saving = nil
            // With whatever stands above it.
            saving.picker.presentingViewController?.dismiss(animated: false)
            discard(saving.items.filter(theirs))
            // Those of another instance are asked for again.
            ready = saving.items.filter { !theirs($0) } + ready
        }
        discard((running + ready).filter(theirs))
        settle()
    }

    /// What `page` started while hidden is not shown any more: it is gone.
    func left(_ page: DownloadPage) {
        untold[ObjectIdentifier(page)] = nil
        saidFull.remove(ObjectIdentifier(page))
        discard((running + ready).filter { $0.page === page && $0.hidden })
    }

    /// The user wants none of these: what else their pages have waiting to be
    /// saved goes too.
    private func dropWaiting(with items: [Item]) {
        discard(ready.filter { other in other.page != nil && items.contains { $0.page === other.page } })
    }

    private func discard(_ items: [Item]) {
        running.removeAll { item in items.contains { $0 === item } }
        ready.removeAll { item in items.contains { $0 === item } }
        for item in items {
            item.stop()
            item.saved?(false)
            item.saved = nil
            try? FileManager.default.removeItem(at: item.directory)
        }
    }

    // MARK: - On screen

    /// Shows what comes next: nothing while a download runs but that it
    /// does, then one picker for all that came.
    private func settle() {
        look()
        lookLater()
        guard running.allSatisfy(\.hidden) else { return }
        if let progress {
            // What stands above it is the user's to answer, and UIKit would
            // take that away in its place.
            guard progress.presentedViewController == nil else { return lookLater() }
            self.progress = nil
            guard progress.presentingViewController == nil else {
                return progress.dismiss(animated: true) { [weak self] in self?.settle() }
            }
        }
        let items = ready.filter { !$0.hidden }
        guard saving == nil, !items.isEmpty else { return }
        ready.removeAll { !$0.hidden }
        let picker = UIDocumentPickerViewController(forExporting: items.compactMap(\.file), asCopy: true)
        picker.delegate = self
        saving = (picker, items)
        present(picker) { [weak self] in
            guard let self, self.saving?.picker === picker else { return false }
            self.look()
            guard self.saving?.items.contains(where: \.hidden) == true else { return true }
            self.takeBack()
            DispatchQueue.main.async { self.settle() }
            return false
        }
    }

    /// The files of a picker that did not come up yet wait again. One that is
    /// up is the user's to answer.
    private func takeBack() {
        guard let saving, saving.picker.presentingViewController == nil else { return }
        self.saving = nil
        ready = saving.items + ready
    }

    /// Looks which pages show now: nothing tells when one does.
    private func look() {
        for item in running + ready + (saving?.items ?? []) where item.hidden || item.isHanded {
            item.hidden = item.page?.isOnScreen == false
        }
        for (id, waiting) in untold where waiting.page.isOnScreen {
            untold[id] = nil
            tell(waiting.page, hidden: false, waiting.name, waiting.why)
        }
    }

    private func lookLater() {
        let hidden = !untold.isEmpty || (running + ready).contains(where: \.hidden)
        guard !looking, hidden || progress?.presentedViewController != nil else { return }
        looking = true
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: Self.interval)
            guard let self else { return }
            self.looking = false
            let shown = self.running.filter(\.hidden)
            self.settle()
            if shown.contains(where: { !$0.hidden }) { self.showProgress() }
            self.lookLater()
        }
    }

    private func showProgress() {
        guard progress == nil, saving == nil, running.contains(where: { !$0.hidden }) else { return }
        let alert = UIAlertController(title: HostText.downloading.text(), message: nil, preferredStyle: .alert)
        alert.addAction(
            UIAlertAction(title: HostText.cancel.text(), style: .cancel) { [weak self] _ in
                guard let self else { return }
                self.progress = nil
                let stopped = self.running.filter { !$0.hidden }
                self.discard(stopped)
                self.dropWaiting(with: stopped)
                DispatchQueue.main.async { self.settle() }
            })
        progress = alert
        present(alert) { [weak self] in self?.progress === alert }
    }

    /// Shows `controller` over what is on screen, once a dialog on its way
    /// in or out is there or gone, unless it is no longer `wanted` by then.
    /// It waits for an alert to be answered, which it would hide unread. Only
    /// the progress is no question, and a failure shows over it.
    /// UIKit makes a save picker ready for a moment before it shows, and
    /// drops without a word what else is to show meanwhile: so this asks
    /// again until `controller` came up.
    private func present(_ controller: UIViewController, wanted: @escaping () -> Bool) {
        guard controller.presentingViewController == nil, wanted() else { return }
        let top = screen()
        let isAsking = top is UIAlertController && top !== progress
        if !isAsking, !top.isBeingDismissed, !top.isBeingPresented, top.viewIfLoaded?.window != nil {
            top.present(controller, animated: true)
            if controller.presentingViewController != nil { return }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
            self?.present(controller, wanted: wanted)
        }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        saved(controller, by: true)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        if let saving, saving.picker === controller { dropWaiting(with: saving.items) }
        saved(controller, by: false)
    }

    private func saved(_ picker: UIDocumentPickerViewController, by user: Bool) {
        guard let saving, saving.picker === picker else { return }
        self.saving = nil
        for item in saving.items {
            item.stop = {}
            item.saved?(user)
            item.saved = nil
        }
        discard(saving.items)
        settle()
    }
}

/// The fetches of the instance's files. The token goes to the file's own
/// address only: a redirect is an answer that is no file.
private final class Fetches: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    struct Failure: Error {
        var name: String?
        var status: Int
        /// Nil when its status says it.
        var why: String?
    }
    typealias Outcome = Result<URL, Failure>

    private final class Fetch {
        let directory: URL
        let done: @MainActor (Outcome) -> Void
        var outcome: Outcome?
        init(directory: URL, done: @escaping @MainActor (Outcome) -> Void) {
            self.directory = directory
            self.done = done
        }
    }
    private let lock = NSLock()
    private var fetches: [Int: Fetch] = [:]

    func begin(_ task: URLSessionTask, directory: URL, done: @escaping @MainActor (Outcome) -> Void) {
        lock.withLock { fetches[task.taskIdentifier] = Fetch(directory: directory, done: done) }
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, downloadTask task: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let fetch = lock.withLock({ fetches[task.taskIdentifier] }) else { return }
        let http = task.response as? HTTPURLResponse
        let status = http?.statusCode ?? 0
        let name = http?.value(forHTTPHeaderField: "Content-Disposition").flatMap(DownloadFile.suggested)
            .map(DownloadFile.name)
        guard (200..<300).contains(status) else {
            fetch.outcome = .failure(Failure(name: name, status: status))
            return
        }
        // The file is gone once this returns.
        let file = fetch.directory.appendingPathComponent(name ?? "download")
        do {
            try FileManager.default.moveItem(at: location, to: file)
            fetch.outcome = .success(file)
        } catch {
            fetch.outcome = .failure(Failure(name: name, status: status, why: error.localizedDescription))
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let fetch = lock.withLock({ fetches.removeValue(forKey: task.taskIdentifier) }) else { return }
        let failure = Failure(name: nil, status: 0, why: error?.localizedDescription ?? "")
        let outcome = fetch.outcome ?? .failure(failure)
        Task { @MainActor in fetch.done(outcome) }
    }
}
