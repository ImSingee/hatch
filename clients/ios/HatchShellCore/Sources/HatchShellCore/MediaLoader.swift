import AVFoundation
import Foundation
import HatchAppCore
import UniformTypeIdentifiers

/// Loads one item for `AVPlayer`, which has no public way to send a header:
/// the asset has a URL of our own scheme, so `AVPlayer` asks here for its
/// bytes, and each is requested under the rules of `MediaAddresses`, every
/// redirect included. The bytes are handed on as they come.
final class MediaLoader: NSObject, AVAssetResourceLoaderDelegate, URLSessionDataDelegate, @unchecked Sendable {
    /// Why a request failed for good.
    struct Failure: Error, Equatable {
        let failure: Media.Failure
        /// A 401 to a request that had the session's token.
        var tokenRefused = false
    }

    /// How long an answer may stand still.
    static let timeout: TimeInterval = 30
    /// The same once it brought bytes, where the rest can be asked for alone.
    /// URLSession may not hear that a server ended the connection right after
    /// it sent some.
    static let stillness: TimeInterval = 10

    let asset: AVURLAsset

    /// One request of `AVPlayer`'s, and the HTTP request that serves it.
    private struct Read {
        let loading: AVAssetResourceLoadingRequest
        var request: MediaRequest
        /// The next byte to hand on, and the last one asked for.
        var offset: Int64
        let end: Int64?
        /// Bytes to drop: a server without ranges begins at the start.
        var skip: Int64 = 0
        /// No answer once already since the last byte.
        var retried = false
        /// Of the answer under way: whether it was asked for with `If-Range`,
        /// whether it brought a byte, and how long it says the file is.
        var checked = false
        var came = false
        var length: Int64?
        /// When its last bytes came.
        var last = DispatchTime.now()

        /// The answer ended before what was asked for: a server may send a
        /// part of a range.
        var isShort: Bool {
            guard let length else { return false }
            return offset < min(length, end.map { $0 + 1 } ?? length)
        }
    }

    /// What the answers say of the file they are bytes of.
    private struct File {
        /// A strong `ETag`.
        var tag: String?
        var modified: String?
        var length: Int64?
        /// It came in ranges.
        var ranges = false
    }

    private let first: MediaRequest
    private let addresses: MediaAddresses
    private let token: String
    private let retryAfter: TimeInterval
    private let stillness: TimeInterval
    /// Everything below is used on this queue only.
    private let queue = DispatchQueue(label: "app.hatch.media-loader")
    private var session: URLSession!
    private var reads: [Int: Read] = [:]
    private var closed = false
    private var file = File()
    /// The file is another one now: no byte of it follows those of the first.
    private var changed = false
    private var last: Failure?
    private let failed: @Sendable (MediaLoader, Failure) -> Void

    /// Why the last request failed; nil once bytes come again.
    var failure: Failure? { queue.sync { changed ? Failure(failure: .failed) : last } }

    /// `failed` is called for every request that failed for good. What was
    /// loaded before may still play.
    init(
        _ load: MediaLoad, retryAfter: TimeInterval = 1, stillness: TimeInterval = MediaLoader.stillness,
        configuration: URLSessionConfiguration = .ephemeral, failed: @escaping @Sendable (MediaLoader, Failure) -> Void
    ) {
        first = load.request
        addresses = load.addresses
        token = load.token
        self.retryAfter = retryAfter
        self.stillness = stillness
        self.failed = failed
        // Says nothing of the item: it is never asked for.
        // A file that names others gets nothing from them.
        asset = AVURLAsset(
            url: URL(string: "hatch-media://item/\(UUID().uuidString)")!,
            options: [AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue])
        super.init()
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.timeoutIntervalForRequest = Self.timeout
        let delegates = OperationQueue()
        delegates.underlyingQueue = queue
        delegates.maxConcurrentOperationCount = 1
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: delegates)
        asset.resourceLoader.setDelegate(self, queue: queue)
    }

    /// Ends every request; the session lets go of this.
    func close() {
        queue.async { [self] in
            closed = true
            for read in reads.values where !read.loading.isFinished { read.loading.finishLoading(with: URLError(.cancelled)) }
            reads = [:]
            session.invalidateAndCancel()
        }
    }

    // MARK: - AVPlayer's requests

    func resourceLoader(
        _ resourceLoader: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource loading: AVAssetResourceLoadingRequest
    ) -> Bool {
        guard !closed else { return false }
        guard !changed else {
            loading.finishLoading(with: Failure(failure: .failed))
            return true
        }
        let data = loading.dataRequest
        // Asked for anew: what failed before may come now.
        last = nil
        start(
            Read(
                loading: loading, request: first, offset: data?.currentOffset ?? 0,
                end: data.flatMap { $0.requestsAllDataToEndOfResource ? nil : $0.requestedOffset + Int64($0.requestedLength) - 1 }))
        return true
    }

    func resourceLoader(_ resourceLoader: AVAssetResourceLoader, didCancel loading: AVAssetResourceLoadingRequest) {
        for (id, read) in reads where read.loading === loading { drop(id) }
    }

    private func start(_ read: Read) {
        var read = read
        read.came = false
        read.length = nil
        var request = URLRequest(url: read.request.url)
        request.setValue("bytes=\(read.offset)-\(read.end.map(String.init) ?? "")", forHTTPHeaderField: "range")
        let version = file.tag ?? file.modified
        read.checked = version != nil
        if let version { request.setValue(version, forHTTPHeaderField: "if-range") }
        // A compressed answer has other bytes than the ranges count.
        request.setValue("identity", forHTTPHeaderField: "accept-encoding")
        if read.request.token { request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
        let task = session.dataTask(with: request)
        reads[task.taskIdentifier] = read
        task.resume()
    }

    /// Forgets a request, whose task then ends without a word.
    private func drop(_ id: Int) {
        reads[id] = nil
        session.getAllTasks { tasks in tasks.first { $0.taskIdentifier == id }?.cancel() }
    }

    private func finish(_ id: Int) {
        guard let read = reads[id] else { return }
        drop(id)
        if !read.loading.isFinished { read.loading.finishLoading() }
    }

    private func fail(_ id: Int, _ failure: Media.Failure, tokenRefused: Bool = false) {
        guard let read = reads[id] else { return }
        drop(id)
        let why = Failure(failure: failure, tokenRefused: tokenRefused)
        last = why
        if !read.loading.isFinished { read.loading.finishLoading(with: why) }
        failed(self, why)
    }

    // MARK: - The server's answers

    /// No library follows a redirect for us: it would copy the token.
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func urlSession(
        _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        let id = dataTask.taskIdentifier
        guard var read = reads[id], let response = response as? HTTPURLResponse else { return completionHandler(.cancel) }
        let status = response.statusCode
        switch status {
        case 200, 206:
            var length = response.expectedContentLength
            if status == 206 {
                guard let range = Self.range(response), range.start == read.offset else {
                    completionHandler(.cancel)
                    return fail(id, .failed)
                }
                length = range.length ?? -1
                // An answer may leave it out (`bytes 0-999/*`).
                read.length = range.length ?? file.length
                reads[id] = read
            } else {
                read.skip = read.offset
                reads[id] = read
            }
            guard isSameFile(response, length: length, checked: read.checked) else {
                changed = true
                completionHandler(.cancel)
                return fail(id, .failed)
            }
            if let information = read.loading.contentInformationRequest {
                guard let type = Self.type(response.mimeType, [read.request.url, first.url]) else {
                    completionHandler(.cancel)
                    return fail(id, .unsupportedSource)
                }
                information.contentType = type
                information.isByteRangeAccessSupported = status == 206
                if length >= 0 { information.contentLength = length }
            }
            guard read.loading.dataRequest != nil else {
                completionHandler(.cancel)
                return finish(id)
            }
            completionHandler(.allow)
        case 300..<400:
            completionHandler(.cancel)
            guard let next = response.value(forHTTPHeaderField: "location").flatMap({
                addresses.redirect(of: read.request, to: $0)
            }) else { return fail(id, .notAllowed) }
            read.request = next
            reads[id] = nil
            start(read)
        default:
            completionHandler(.cancel)
            fail(id, Media.Failure(status: status), tokenRefused: status == 401 && read.request.token)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let id = dataTask.taskIdentifier
        guard var read = reads[id] else { return }
        let skipped = min(read.skip, Int64(data.count))
        read.skip -= skipped
        var data = data.dropFirst(Int(skipped))
        if let end = read.end { data = data.prefix(Int(max(0, end - read.offset + 1))) }
        read.offset += Int64(data.count)
        // Only what the player had not yet: a server without ranges sends the
        // beginning again, and would be asked for ever.
        let begins = !read.came && !data.isEmpty
        if !data.isEmpty {
            read.retried = false
            read.came = true
            read.last = .now()
            last = nil
        }
        reads[id] = read
        if begins, file.ranges { watch(id) }
        if !data.isEmpty { read.loading.dataRequest?.respond(with: Data(data)) }
        if let end = read.end, read.offset > end { finish(id) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let id = task.taskIdentifier
        guard let read = reads[id] else { return }
        guard error != nil || read.isShort else { return finish(id) }
        guard !read.retried else { return fail(id, .network) }
        reads[id] = nil
        again(read, atOnce: error == nil && read.came)
    }

    /// Gives up an answer that stands still.
    private func watch(_ id: Int) {
        guard let read = reads[id] else { return }
        queue.asyncAfter(deadline: read.last + stillness) { [weak self] in
            guard let self, let now = reads[id] else { return }
            guard now.last == read.last else { return watch(id) }
            drop(id)
            again(now, atOnce: true)
        }
    }

    /// Once more, from the first byte it has not.
    private func again(_ read: Read, atOnce: Bool) {
        var read = read
        read.request = first
        read.skip = 0
        if atOnce { return start(read) }
        read.retried = true
        let loading = read.loading
        queue.asyncAfter(deadline: .now() + retryAfter) { [weak self] in
            guard let self, !closed, !loading.isCancelled, !loading.isFinished else { return }
            start(read)
        }
    }

    // MARK: - Reading an answer

    /// Whether an answer is of the file the first one was of. It adds what it
    /// says of it.
    private func isSameFile(_ response: HTTPURLResponse, length: Int64, checked: Bool) -> Bool {
        let tag = response.value(forHTTPHeaderField: "etag").flatMap { $0.hasPrefix("\"") ? $0 : nil }
        // A date of this very second names no version: the file may change
        // within it, or the server says "now" each time.
        let modified = response.value(forHTTPHeaderField: "last-modified")
            .flatMap { $0 == response.value(forHTTPHeaderField: "date") ? nil : $0 }
        if let known = file.tag, let tag {
            guard known == tag else { return false }
        } else if let known = file.modified, let modified {
            guard known == modified else { return false }
        } else if response.statusCode == 200, checked, file.ranges {
            // The whole file, asked for a part of the one it had.
            return false
        }
        if let known = file.length, length >= 0, known != length { return false }
        file.tag = file.tag ?? tag
        file.modified = file.modified ?? modified
        file.length = file.length ?? (length >= 0 ? length : nil)
        file.ranges = file.ranges || response.statusCode == 206
        return true
    }

    /// `bytes 0-1/2048`: where it begins and how long the file is.
    private static func range(_ response: HTTPURLResponse) -> (start: Int64, length: Int64?)? {
        guard let text = response.value(forHTTPHeaderField: "content-range"), text.lowercased().hasPrefix("bytes ")
        else { return nil }
        let parts = text.dropFirst(6).split(separator: "/")
        guard parts.count == 2, let start = parts[0].split(separator: "-").first.flatMap({ Int64($0) }) else { return nil }
        return (start, Int64(parts[1]))
    }

    /// The file's type: the server's word, or the ending of a name when the
    /// server has none: the address it came from, then the one asked for. Nil
    /// for what is no sound or video.
    static func type(_ mime: String?, _ urls: [URL]) -> String? {
        let types = [mime.flatMap { UTType(mimeType: $0) }] + urls.map { UTType(filenameExtension: $0.pathExtension) }
        return types.compactMap { $0 }.first { $0.conforms(to: .audiovisualContent) }?.identifier
    }
}
