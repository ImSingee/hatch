import HatchShellCore
import OSLog
import UIKit
import WebKit

/// The files the user downloads (`docs/platform-ui-host.md`, "Downloads"):
/// the instance's, which this fetches itself with the session, and those a
/// web App or a page starts, which WebKit fetches. Each is written to a
/// directory of the app's own first; once it is whole, the system asks the
/// user where it goes. A download that takes longer shows that it runs, and
/// one that failed says why.
@MainActor
final class Downloads: NSObject, WKDownloadDelegate, UIDocumentPickerDelegate {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "downloads")
    /// How many files may be on their way at once: a page cannot fill the
    /// device.
    private static let most = 20
    /// How long a download runs before it shows.
    nonisolated static let quiet: UInt64 = 700_000_000

    /// One download, under way or waiting for the user to save it.
    fileprivate final class Item {
        let origin: String
        /// Holds the file alone, so it keeps its own name.
        let directory: URL
        var file: URL?
        var stop: () -> Void = {}
        init(origin: String, directory: URL) {
            self.origin = origin
            self.directory = directory
        }
    }

    let staging: URL
    private let screen: () -> UIViewController
    private lazy var session = URLSession(configuration: Self.configuration, delegate: fetches, delegateQueue: nil)
    private let fetches = Fetches()
    private var running: [Item] = []
    private var ready: [Item] = []
    /// WebKit's downloads under way.
    private var web: [ObjectIdentifier: Item] = [:]
    /// The files the system's picker saves now.
    private var saving: (picker: UIDocumentPickerViewController, items: [Item])?
    private var progress: UIAlertController?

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
    func fetch(_ url: URL, from origin: String, token: String, refused: @escaping () -> Void) {
        guard let item = begin(origin) else { return }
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
    }

    // MARK: - What a page downloads

    /// A file a page asked for by a load, which WebKit takes for a page
    /// until the instance answers.
    struct Awaited { fileprivate let item: Item }

    /// Shows the load of a file from `origin` as a download that runs; `stop`
    /// ends the load. Nil when no more may run: the answer decides then.
    func expect(from origin: String, stop: @escaping () -> Void) -> Awaited? {
        guard let item = begin(origin) else { return nil }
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

    /// Takes over what WebKit downloads for a page of `origin`: the file it
    /// waited for (`awaited`), unless the user gave that up.
    func take(_ download: WKDownload, from origin: String, awaited: Awaited? = nil) {
        if let awaited, !running.contains(where: { $0 === awaited.item }) { return download.cancel() }
        guard let item = awaited?.item ?? begin(origin) else { return download.cancel() }
        item.stop = { download.cancel() }
        web[ObjectIdentifier(download)] = item
        download.delegate = self
        kept[ObjectIdentifier(download)] = download
    }
    /// WebKit holds a download no longer than its view.
    private var kept: [ObjectIdentifier: WKDownload] = [:]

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

    // MARK: - Under way

    private func begin(_ origin: String) -> Item? {
        let held = running.count + ready.count + (saving?.items.count ?? 0)
        let directory = staging.appendingPathComponent(UUID().uuidString, isDirectory: true)
        guard held < Self.most,
            (try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)) != nil
        else {
            Self.log.error("a download did not start: \(held) held")
            return nil
        }
        let item = Item(origin: origin, directory: directory)
        running.append(item)
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: Self.quiet)
            if let self, self.running.contains(where: { $0 === item }) { self.showProgress() }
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
            saving.picker.dismiss(animated: false)
            discard(saving.items)
        }
        discard((running + ready).filter(theirs))
        settle()
    }

    private func discard(_ items: [Item]) {
        running.removeAll { item in items.contains { $0 === item } }
        ready.removeAll { item in items.contains { $0 === item } }
        for item in items {
            item.stop()
            try? FileManager.default.removeItem(at: item.directory)
        }
    }

    // MARK: - On screen

    /// Shows what comes next: nothing while a download runs but that it
    /// does, then one picker for all that came.
    private func settle() {
        guard running.isEmpty else { return }
        if let progress {
            self.progress = nil
            guard progress.presentingViewController == nil else {
                return progress.dismiss(animated: true) { [weak self] in self?.settle() }
            }
        }
        guard saving == nil, !ready.isEmpty else { return }
        let items = ready
        ready = []
        let picker = UIDocumentPickerViewController(forExporting: items.compactMap(\.file), asCopy: true)
        picker.delegate = self
        saving = (picker, items)
        present(picker) { [weak self] in self?.saving?.picker === picker }
    }

    private func showProgress() {
        guard progress == nil, saving == nil else { return }
        let alert = UIAlertController(title: HostText.downloading.text(), message: nil, preferredStyle: .alert)
        alert.addAction(
            UIAlertAction(title: HostText.cancel.text(), style: .cancel) { [weak self] _ in
                guard let self else { return }
                self.progress = nil
                self.discard(self.running)
                DispatchQueue.main.async { self.settle() }
            })
        progress = alert
        present(alert) { [weak self] in self?.progress === alert }
    }

    /// Shows `controller` over what is on screen, once a dialog on its way
    /// in or out is there or gone, unless it is no longer `wanted` by then.
    private func present(_ controller: UIViewController, wanted: @escaping () -> Bool) {
        guard wanted() else { return }
        let top = screen()
        guard !top.isBeingDismissed, !top.isBeingPresented, top.viewIfLoaded?.window != nil else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
                self?.present(controller, wanted: wanted)
            }
            return
        }
        top.present(controller, animated: true)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        saved(controller)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        saved(controller)
    }

    private func saved(_ picker: UIDocumentPickerViewController) {
        guard let saving, saving.picker === picker else { return }
        self.saving = nil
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
