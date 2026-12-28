import Foundation
import HatchAppCore
import OSLog
import UniformTypeIdentifiers

/// What the user picked, copied into a directory of the session's own.
public struct PickedCopy: Sendable {
    public let url: URL
    /// Its media type, empty when nobody knows.
    public let type: String
    public init(url: URL, type: String) {
        self.url = url
        self.type = type
    }
}

/// What the user is offered to share.
public enum DeviceShare: Equatable, Sendable {
    /// A text, a link or both.
    case words(text: String?, url: URL?)
    case file(URL)
}

/// Why no picker or share sheet came up, or nothing of it came.
public enum Unpicked: Error, Sendable {
    /// Another picker or dialog is up.
    case busy
    /// The App left the screen before it could.
    case notInFront
    case failed(String)
}

/// A file on its way to the user, in a directory that holds it alone.
public protocol OutgoingFile: AnyObject {
    var directory: URL { get }
}

/// What `AppDevice` has the app do on screen.
@MainActor
public protocol DeviceShell: AnyObject {
    /// Whether the user sees the App now.
    var isOnScreen: Bool { get }
    /// Has the user pick, and copies that into `directory`; nothing when
    /// they changed their mind.
    func pick(_ pick: DevicePick, into directory: URL) async throws -> [PickedCopy]
    /// Takes a picker or a share sheet down whose App went.
    func endPick()
    /// Whether something on the device opened it.
    func open(_ url: URL) async -> Bool
    func copy(_ text: String)
    /// A new directory for a file to share. It is the caller's until the
    /// share sheet has the file.
    func beginShare() throws -> URL
    /// Shows the share sheet, and does not wait for the user. None shows
    /// once it is not `wanted`, which is asked last of all. A file it has
    /// stays for a while: who gets it may still read it.
    func share(_ share: DeviceShare, wanted: @MainActor () -> Bool) async throws
    /// Shows that a file is on its way; `stop` runs when the user stops it.
    func beginSave(stop: @escaping @MainActor () -> Void) -> (any OutgoingFile)?
    /// Asks the user where `file` goes, once they see the App; whether they
    /// saved it.
    func save(_ outgoing: any OutgoingFile, _ file: URL) async -> Bool
    /// Nothing comes of it, unless the user is asked already.
    func endSave(_ outgoing: any OutgoingFile)
    func send(_ event: String, _ data: [String: Any])
    /// The instance answered 401.
    func unauthorized()
    /// Keeps the app running off screen as long as the system lets it;
    /// `expired` runs when it no longer does. The answer ends that.
    func keepRunning(_ expired: @escaping @MainActor () -> Void) -> @MainActor () -> Void
}

/// The calls of `device` for one App session
/// (`docs/app-native-runtime.md`, "Files, links, the clipboard and sharing").
///
/// The App sees no more than it needs: an id for a file the user picked,
/// never its path; no way to name an address outside its own webhook; and
/// nothing of what is on the clipboard or of what the user does with a share
/// sheet. What an App holds and moves is its
/// session's, and goes with it.
@MainActor
public final class AppDevice: DeviceCallHandler {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "device")
    nonisolated public static let maxPicked = 50
    nonisolated static let maxHeld = 100
    nonisolated static let maxTransfers = 4
    nonisolated private static let maxEarly = 100

    /// A file the App holds, and how many of its calls use it now.
    @MainActor private final class Held {
        let id = UUID().uuidString
        let copy: PickedCopy
        let size: Int
        var uses = 0
        var isReleased = false
        init(copy: PickedCopy, size: Int) {
            self.copy = copy
            self.size = size
        }
    }

    /// An upload, a save or a file to share under way.
    @MainActor private final class Transfer {
        /// Why it stops, once it does.
        var stopped: Refused?
        var task: URLSessionTask?
        var onStop: () -> Void = {}
        /// Ends what keeps the app running off screen for it.
        var rest: @MainActor () -> Void = {}
        /// Its bytes are here: from now on it waits for the user, which needs
        /// no time off screen, and the end of that time is not its end.
        func arrived() {
            rest()
            rest = {}
        }
        func stop(_ why: Refused) {
            guard stopped == nil else { return }
            stopped = why
            task?.cancel()
            onStop()
        }
    }
    private typealias Refused = DeviceCall.Refusal

    private let addresses: MediaAddresses
    private let token: String
    private let shell: any DeviceShell
    private let directory: URL
    private let requests: DeviceRequests
    private var files: [String: Held] = [:]
    private var transfers: [String: Transfer] = [:]
    /// Transfers cancelled before their own call came here, which may take
    /// longer to read than the cancel; the oldest first.
    private var early: [String] = []
    private var ended = false

    /// `directory` is the session's own, for the copies of what the user
    /// picks. Nil for an id that is not a plain App id.
    public convenience init?(origin: URL, appId: String, token: String, directory: URL, shell: any DeviceShell) {
        self.init(origin: origin, appId: appId, token: token, directory: directory, shell: shell, standstill: 120)
    }

    /// `standstill`: how long nothing of an upload may move, in seconds.
    init?(
        origin: URL, appId: String, token: String, directory: URL, shell: any DeviceShell, standstill: TimeInterval
    ) {
        guard let addresses = MediaAddresses(origin: origin, appId: appId) else { return nil }
        requests = DeviceRequests(standstill: standstill)
        self.addresses = addresses
        self.token = token
        self.directory = directory
        self.shell = shell
    }

    public nonisolated func call(_ call: DeviceCall) async -> [String: Any] {
        do {
            return try await answer(call)
        } catch {
            return (error as? DeviceCall.Refusal)?.envelope ?? Self.failed("\(error)").envelope
        }
    }

    /// To be told of each call's `input` as it comes, in that order: the calls
    /// are answered apart, and one may let go of a file before another that
    /// came first uses it. The answer is to run once the call is answered.
    public func expects(_ input: Any?) -> @MainActor () -> Void {
        guard let id = (input as? [String: Any])?["id"] as? String, let held = files[id], !held.isReleased else { return {} }
        held.uses += 1
        return { self.used(held) }
    }

    /// The session ended: nothing goes on, and no copy stays.
    public func end() {
        guard !ended else { return }
        ended = true
        shell.endPick()
        for transfer in transfers.values { transfer.stop(Self.over) }
        files = [:]
        requests.end()
        try? FileManager.default.removeItem(at: directory)
    }

    nonisolated private static var over: Refused { Refused("unavailable", "The App stopped.") }
    nonisolated private static var cancelled: Refused { Refused("cancelled", "The App cancelled this.") }
    nonisolated private static func failed(_ why: String) -> Refused { Refused("failed", why) }
    nonisolated private static var unseen: Refused { Refused("not_in_front", "The App is not on screen.") }
    nonisolated private static func gone(_ name: String) -> Refused {
        Refused("file_gone", "\(name) can no longer be read.")
    }

    private func answer(_ call: DeviceCall) async throws -> [String: Any] {
        guard !ended else { throw Self.over }
        switch call {
        case .pick(let pick): return ["ok": true, "files": try await self.pick(pick)]
        case .read(let id): return ["ok": true, "content": try await using(id) { try await self.read($0) }]
        case .upload(let id, let file, let path, let method):
            let url = try webhook(path)
            return try await using(file) { held in
                try await self.transferred(id) { try await self.upload(id, held, to: url, method, $0) }
            }
        case .save(let id, let source, let name):
            var url: URL?
            if case .backend(let path) = source { url = try webhook(path) }
            try shown()
            return try await transferred(id) { try await self.save(source, from: url, name, $0) }
        case .cancel(let id):
            if let transfer = transfers[id] {
                transfer.stop(Self.cancelled)
            } else {
                early = early.suffix(Self.maxEarly - 1) + [id]
            }
        case .release(let ids):
            for id in ids {
                guard let held = files[id] else { continue }
                held.isReleased = true
                deleteUnused(held)
            }
        case .open(let url):
            try shown()
            guard await shell.open(url) else {
                throw Refused("no_handler", "Nothing on this device opens this link.")
            }
        case .copy(let text):
            try shown()
            shell.copy(text)
        case .share(let text, let url):
            try shown()
            try await self.share(.words(text: text, url: url)) { true }
        case .sharePicked(let id, let file):
            return try await using(file) { held in
                try self.shown()
                return try await self.transferred(id) { transfer in
                    try await self.share(transfer) { directory in
                        let (from, copy) = (held.copy.url, directory.appendingPathComponent(held.copy.url.lastPathComponent))
                        // The session's own copy goes with it.
                        do {
                            try await Task.detached { try FileManager.default.copyItem(at: from, to: copy) }.value
                        } catch { throw Self.gone(from.lastPathComponent) }
                        return .file(copy)
                    }
                }
            }
        case .shareFile(let id, let source, let name):
            var url: URL?
            if case .backend(let path) = source { url = try webhook(path) }
            try shown()
            return try await transferred(id) { transfer in
                try await self.share(transfer) { try await self.obtain(source, from: url, name, $0, transfer) }
            }
        }
        return ["ok": true]
    }

    private func shown() throws {
        guard shell.isOnScreen else { throw Self.unseen }
    }

    /// The file `id`, which stays until `work` is done with it though the App
    /// lets go of it meanwhile: a request opens its file later than it begins.
    private func using<T>(_ id: String, _ work: (Held) async throws -> T) async throws -> T {
        guard let held = files[id] else { throw Refused("file_gone", "The App does not hold this file.") }
        held.uses += 1
        defer { used(held) }
        return try await work(held)
    }

    private func used(_ held: Held) {
        held.uses -= 1
        deleteUnused(held)
    }

    private func deleteUnused(_ held: Held) {
        guard held.isReleased, held.uses == 0 else { return }
        files[held.id] = nil
        try? FileManager.default.removeItem(at: held.copy.url)
    }

    private func webhook(_ path: String) throws -> URL {
        guard let request = addresses.request(path, as: .upload) else {
            throw Refused(
                "not_allowed",
                "A file goes to and comes from a path of the App's own webhook only, such as /photos. "
                    + "Refused: \(path.prefix(200))")
        }
        return request.url
    }

    // MARK: - Files the user picks

    private func pick(_ pick: DevicePick) async throws -> [[String: Any]] {
        try shown()
        // Each pick has a directory of its own: two files may share a name.
        let place = directory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        var kept = false
        defer { if !kept { try? FileManager.default.removeItem(at: place) } }
        let copies: [PickedCopy]
        do {
            try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
            copies = try await shell.pick(pick, into: place)
        } catch Unpicked.busy {
            throw Refused("busy", "Another picker or dialog is open.")
        } catch Unpicked.notInFront {
            throw Self.unseen
        } catch Unpicked.failed(let why) {
            throw Self.failed(why)
        }
        guard !ended else { throw Self.over }
        guard copies.count <= Self.maxPicked, files.count + copies.count <= Self.maxHeld else {
            throw Refused(
                "too_many",
                "At most \(Self.maxPicked) files at once and \(Self.maxHeld) held: release() those that are done.")
        }
        let picked = try copies.map { copy -> Held in
            let about = try? FileManager.default.attributesOfItem(atPath: copy.url.path)
            guard let about, let size = about[.size] as? NSNumber else { throw Self.gone(copy.url.lastPathComponent) }
            // What the system shows as one document may be a folder.
            guard about[.type] as? FileAttributeType == .typeRegular else {
                throw Self.failed("\(copy.url.lastPathComponent) is a folder, not a file.")
            }
            return Held(copy: copy, size: size.intValue)
        }
        kept = !picked.isEmpty
        return picked.map { held in
            files[held.id] = held
            return ["id": held.id, "name": held.copy.url.lastPathComponent, "size": held.size, "type": held.copy.type]
        }
    }

    private func read(_ held: Held) async throws -> String {
        guard held.size <= DeviceCall.maxContent else {
            throw Refused(
                "too_large",
                "An App reads at most 8 MiB of a file. Larger ones go to its backend with upload().")
        }
        let url = held.copy.url
        let content = await Task.detached { try? Data(contentsOf: url).base64EncodedString() }.value
        guard let content else { throw Self.gone(url.lastPathComponent) }
        return content
    }

    // MARK: - Files the user shares

    private func share(_ share: DeviceShare, wanted: @MainActor () -> Bool) async throws {
        do {
            try await shell.share(share, wanted: wanted)
        } catch Unpicked.busy {
            throw Refused("busy", "A picker, a share sheet or another dialog is open.")
        } catch Unpicked.notInFront {
            throw Self.unseen
        } catch Unpicked.failed(let why) {
            throw Self.failed(why)
        }
    }

    /// Has the user share what `obtain` writes into the directory it gets.
    private func share(_ transfer: Transfer, _ obtain: (URL) async throws -> Obtained) async throws -> [String: Any] {
        let directory = try shell.beginShare()
        do {
            switch try await obtain(directory) {
            case .answer(let answer):
                try? FileManager.default.removeItem(at: directory)
                return answer
            case .file(let file):
                transfer.arrived()
                if let stopped = transfer.stopped { throw stopped }
                try shown()
                try await share(.file(file)) { transfer.stopped == nil }
                return ["ok": true]
            }
        } catch {
            try? FileManager.default.removeItem(at: directory)
            throw error is Refused ? error : Self.failed("The file could not be shared: \(error.localizedDescription)")
        }
    }

    /// The system, and who gets a file, know what it is by the ending of its
    /// name only: a name without one gets that of `type`.
    nonisolated private static func typed(_ name: String, _ type: String) -> String {
        let plain = type.prefix { $0 != ";" }.trimmingCharacters(in: .whitespaces).lowercased()
        guard !name.contains("."), let ending = UTType(mimeType: plain)?.preferredFilenameExtension else { return name }
        return "\(name).\(ending)"
    }

    /// What became of a file for the user: it is there, or the backend
    /// answered something else.
    private enum Obtained {
        case file(URL)
        case answer([String: Any])
    }

    /// Writes the file of `source`, the backend's at `url`, into `directory`.
    private func obtain(
        _ source: DeviceCall.Source, from url: URL?, _ name: String?, _ directory: URL, _ transfer: Transfer
    ) async throws -> Obtained {
        let file = directory.appendingPathComponent("file")
        var named = name
        var type = ""
        if let url {
            let answer = try await requests.download(request(url, "GET"), to: file, begins: { transfer.task = $0 })
            guard (200..<300).contains(answer.status) else { return .answer(try judged(answer)) }
            type = answer.type
            named = named ?? answer.disposition.flatMap(DownloadFile.suggested)
                ?? url.absoluteString.prefix { $0 != "?" }.split(separator: "/").last.map(DownloadFile.percentDecoded)
        } else if case .content(let content, let made) = source {
            type = made
            try await Task.detached { try content.write(to: file) }.value
        }
        let whole = directory.appendingPathComponent(DownloadFile.name(Self.typed(DownloadFile.name(named ?? ""), type)))
        if whole != file { try FileManager.default.moveItem(at: file, to: whole) }
        return .file(whole)
    }

    // MARK: - Transfers

    private func transferred(_ id: String, _ work: (Transfer) async throws -> [String: Any]) async throws
        -> [String: Any]
    {
        if let index = early.firstIndex(of: id) {
            early.remove(at: index)
            throw Self.cancelled
        }
        guard transfers[id] == nil else { throw Refused("invalid_argument", "A transfer needs an id of its own.") }
        guard transfers.count < Self.maxTransfers else {
            throw Refused("too_many", "At most \(Self.maxTransfers) files at a time.")
        }
        let transfer = Transfer()
        transfers[id] = transfer
        transfer.rest = shell.keepRunning { transfer.stop(Refused("unavailable", "The system stopped it off screen.")) }
        defer {
            transfers[id] = nil
            transfer.arrived()
        }
        do {
            return try await work(transfer)
        } catch {
            throw transfer.stopped ?? error
        }
    }

    private func request(_ url: URL, _ method: String) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    private func upload(_ id: String, _ held: Held, to url: URL, _ method: String, _ transfer: Transfer) async throws
        -> [String: Any]
    {
        var request = request(url, method)
        request.setValue("streamed", forHTTPHeaderField: "x-hatch-body")
        request.setValue(
            held.copy.type.isEmpty ? "application/octet-stream" : held.copy.type, forHTTPHeaderField: "Content-Type")
        let size = held.size
        let answer = try await requests.upload(request, held.copy.url, size, begins: { transfer.task = $0 }) {
            [weak self] sent in
            guard let self, transfers[id] === transfer, transfer.stopped == nil else { return }
            shell.send(HostEvents.filesProgress, ["transfer": id, "sent": sent, "total": size])
        }
        return try judged(answer)
    }

    /// What the backend said, for the App to judge.
    private func judged(_ answer: DeviceRequests.Answer) throws -> [String: Any] {
        if (300..<400).contains(answer.status) {
            throw Refused("not_allowed", "The backend answered with a redirect.")
        }
        if answer.status == 401 { shell.unauthorized() }
        guard let body = answer.body else { throw Self.failed("The backend answered with more than 1 MiB.") }
        return [
            "ok": true, "status": answer.status, "type": answer.type, "body": String(decoding: body, as: UTF8.self),
        ]
    }

    private func save(_ source: DeviceCall.Source, from url: URL?, _ name: String?, _ transfer: Transfer) async throws
        -> [String: Any]
    {
        var byUser = false
        let stop = {
            byUser = true
            transfer.stop(Refused("cancelled", "The user stopped it."))
        }
        guard let outgoing = shell.beginSave(stop: stop) else { throw Self.failed("Too many files are on their way.") }
        let file: URL
        do {
            switch try await obtain(source, from: url, name, outgoing.directory, transfer) {
            case .answer(let answer):
                shell.endSave(outgoing)
                return answer
            case .file(let whole): file = whole
            }
            transfer.arrived()
            if let stopped = transfer.stopped { throw stopped }
        } catch {
            shell.endSave(outgoing)
            if byUser { return ["ok": true, "result": "cancelled"] }
            throw error is Refused ? error : Self.failed("The file could not be saved: \(error.localizedDescription)")
        }
        // The App may take it back until the user is asked.
        transfer.onStop = { [shell] in shell.endSave(outgoing) }
        let saved = await shell.save(outgoing, file)
        transfer.onStop = {}
        if !saved, !byUser, let stopped = transfer.stopped { throw stopped }
        return ["ok": true, "result": saved ? "saved" : "cancelled"]
    }
}

/// The requests of one session's files. They follow no redirect, so the
/// token stays with the address it was meant for.
private final class DeviceRequests: NSObject, URLSessionDataDelegate, URLSessionDownloadDelegate, @unchecked Sendable {
    struct Answer: Sendable {
        var status: Int
        var type: String
        var disposition: String?
        /// Nil when it is longer than the App may have.
        var body: Data?
    }
    private static let maxAnswer = 1024 * 1024
    /// The platform gives up on a silent backend after five minutes.
    private static let silence: TimeInterval = 6 * 60
    /// How long nothing of a file may move on its way to the backend. The
    /// platform takes all of it, also of one that is refused, and may need 20
    /// seconds to start the backend first; a slow network is told of a MiB at
    /// a time. Whoever takes no more and stays may have answered: URLSession
    /// says so only once the task ends.
    private let standstill: TimeInterval
    private static let progressEvery: TimeInterval = 0.25

    private final class Work {
        /// Where a file of the backend goes.
        let to: URL?
        /// The file that is sent.
        let from: URL?
        let progress: (@MainActor (Int64) -> Void)?
        let done: CheckedContinuation<Answer, Error>
        var body: Data? = Data()
        var failure: Error?
        var told: TimeInterval = 0
        var toldAll = false
        /// When something of it moved last.
        var moved = ProcessInfo.processInfo.systemUptime
        /// It was ended because nothing moved, and what was answered by then.
        var stoodStill = false
        var answered: HTTPURLResponse?
        init(
            from: URL?, to: URL?, progress: (@MainActor (Int64) -> Void)?, done: CheckedContinuation<Answer, Error>
        ) {
            self.from = from
            self.to = to
            self.progress = progress
            self.done = done
        }
    }

    private let lock = NSLock()
    private var works: [Int: Work] = [:]
    private var session: URLSession!

    init(standstill: TimeInterval) {
        self.standstill = standstill
        super.init()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.timeoutIntervalForRequest = Self.silence
        configuration.timeoutIntervalForResource = 24 * 60 * 60
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }

    /// The session holds this until it ends.
    func end() { session.invalidateAndCancel() }

    @MainActor func upload(
        _ request: URLRequest, _ file: URL, _ size: Int, begins: (URLSessionTask) -> Void,
        progress: @escaping @MainActor (Int64) -> Void
    ) async throws -> Answer {
        // Not `fromFile`: that counts all as sent once an answer comes, though
        // the answer waits until it is.
        var request = request
        request.setValue(String(size), forHTTPHeaderField: "Content-Length")
        let task = session.uploadTask(withStreamedRequest: request)
        let watch = Task { [weak self] in
            while let left = self?.standstillLeft(task, size) {
                try await Task.sleep(nanoseconds: UInt64(left * 1_000_000_000))
            }
        }
        defer { watch.cancel() }
        return try await run(task, from: file, begins, progress)
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, needNewBodyStream completionHandler: @escaping (InputStream?) -> Void
    ) {
        completionHandler(work(task)?.from.flatMap { InputStream(url: $0) })
    }

    /// How long nothing of the upload may move yet, in seconds; nil once it is
    /// sent, or over, as it is when that was too long.
    private func standstillLeft(_ task: URLSessionTask, _ size: Int) -> TimeInterval? {
        lock.withLock {
            guard task.countOfBytesSent < size else { return nil }
            // It begins in a moment.
            guard let work = works[task.taskIdentifier] else { return task.state == .suspended ? 0.05 : nil }
            let left = work.moved + standstill - ProcessInfo.processInfo.systemUptime
            if left > 0 { return left }
            work.stoodStill = true
            task.cancel()
            return nil
        }
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics
    ) {
        work(task)?.answered = metrics.transactionMetrics.last?.response as? HTTPURLResponse
    }

    /// Writes the backend's file to `file`, a new one; what else it answers
    /// is the answer's body.
    @MainActor func download(_ request: URLRequest, to file: URL, begins: (URLSessionTask) -> Void) async throws
        -> Answer
    {
        try await run(session.downloadTask(with: request), to: file, begins, nil)
    }

    @MainActor private func run(
        _ task: URLSessionTask, from: URL? = nil, to: URL? = nil, _ begins: (URLSessionTask) -> Void,
        _ progress: (@MainActor (Int64) -> Void)?
    ) async throws -> Answer {
        begins(task)
        return try await withCheckedThrowingContinuation { done in
            lock.withLock { works[task.taskIdentifier] = Work(from: from, to: to, progress: progress, done: done) }
            task.resume()
        }
    }

    private func work(_ task: URLSessionTask) -> Work? { lock.withLock { works[task.taskIdentifier] } }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64,
        totalBytesExpectedToSend: Int64
    ) {
        guard let work = work(task) else { return }
        let now = ProcessInfo.processInfo.systemUptime
        lock.withLock { work.moved = now }
        guard let progress = work.progress, !work.toldAll else { return }
        let all = totalBytesSent == totalBytesExpectedToSend
        guard all || now - work.told >= Self.progressEvery else { return }
        work.told = now
        work.toldAll = all
        Task { @MainActor in progress(totalBytesSent) }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let work = work(dataTask), let body = work.body else { return }
        work.body = body.count + data.count > Self.maxAnswer ? nil : body + data
        // What it is does not matter any more.
        if work.body == nil { dataTask.cancel() }
    }

    /// A file may have any size, what the backend says instead of one may not.
    func urlSession(
        _ session: URLSession, downloadTask task: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
        totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64
    ) {
        guard totalBytesWritten > Self.maxAnswer, let work = work(task),
            let status = (task.response as? HTTPURLResponse)?.statusCode, !(200..<300).contains(status)
        else { return }
        work.body = nil
        task.cancel()
    }

    func urlSession(
        _ session: URLSession, downloadTask task: URLSessionDownloadTask, didFinishDownloadingTo location: URL
    ) {
        guard let work = work(task), let to = work.to else { return }
        let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
        // The file is gone once this returns.
        do {
            if (200..<300).contains(status) {
                try FileManager.default.moveItem(at: location, to: to)
            } else {
                let handle = try FileHandle(forReadingFrom: location)
                defer { try? handle.close() }
                let body = try handle.read(upToCount: Self.maxAnswer + 1) ?? Data()
                work.body = body.count > Self.maxAnswer ? nil : body
            }
        } catch {
            work.failure = DeviceCall.Refusal("failed", "The file could not be saved: \(error.localizedDescription)")
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let work = lock.withLock({ works.removeValue(forKey: task.taskIdentifier) }) else { return }
        if let failure = work.failure { return work.done.resume(throwing: failure) }
        // A refusal counts without the words it came with, which are not to be
        // had; anything else needs them.
        if work.stoodStill, (work.answered?.statusCode ?? 0) < 400 {
            return work.done.resume(
                throwing: DeviceCall.Refusal("unavailable", "Nothing of the file moved for too long."))
        }
        if let error, work.body != nil, !work.stoodStill { return work.done.resume(throwing: Self.refusal(error)) }
        guard let http = (task.response ?? work.answered) as? HTTPURLResponse else {
            return work.done.resume(throwing: DeviceCall.Refusal("unavailable", "No answer from the instance."))
        }
        work.done.resume(
            returning: Answer(
                status: http.statusCode, type: http.value(forHTTPHeaderField: "Content-Type") ?? "",
                disposition: http.value(forHTTPHeaderField: "Content-Disposition"), body: work.body))
    }

    private static func refusal(_ error: Error) -> DeviceCall.Refusal {
        let own: [URLError.Code] = [
            .cannotCreateFile, .cannotOpenFile, .cannotWriteToFile, .cannotMoveFile, .cannotCloseFile,
        ]
        if let code = (error as? URLError)?.code {
            if own.contains(code) { return DeviceCall.Refusal("failed", error.localizedDescription) }
            if [.fileDoesNotExist, .noPermissionsToReadFile].contains(code) {
                return DeviceCall.Refusal("file_gone", "The file can no longer be read.")
            }
        }
        return DeviceCall.Refusal("unavailable", "No answer from the instance: \(error.localizedDescription)")
    }
}
