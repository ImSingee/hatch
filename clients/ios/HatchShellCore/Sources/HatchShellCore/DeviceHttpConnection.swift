import Foundation
import Network

/// The bytes of one connection.
@MainActor
protocol DeviceHttpStream: AnyObject {
    /// Gives every piece that comes to `received`, until the sender hangs up
    /// or the connection fails: `ended`.
    func start(received: @escaping (Data) -> Void, ended: @escaping () -> Void)
    /// Sends `data`, after the `last` of which nothing follows. `sent` hears
    /// once there is room for more, or that the connection failed.
    func send(_ data: Data, last: Bool, sent: @escaping (Bool) -> Void)
    /// Closes it. What was sent still goes out; nobody is called any more.
    func close()
}

@MainActor
final class DeviceHttpSocket: DeviceHttpStream {
    private let connection: NWConnection
    private var received: ((Data) -> Void)?
    private var ended: (() -> Void)?

    init(_ connection: NWConnection) { self.connection = connection }

    func start(received: @escaping (Data) -> Void, ended: @escaping () -> Void) {
        self.received = received
        self.ended = ended
        connection.stateUpdateHandler = { [weak self] state in
            MainActor.assumeIsolated {
                switch state {
                case .failed, .waiting: self?.ended?()
                default: return
                }
            }
        }
        connection.start(queue: .main)
        receive()
    }

    private func receive() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, last, error in
            MainActor.assumeIsolated {
                guard let self, self.received != nil else { return }
                if let data, !data.isEmpty { self.received?(data) }
                if last || error != nil { self.ended?() } else { self.receive() }
            }
        }
    }

    func send(_ data: Data, last: Bool, sent: @escaping (Bool) -> Void) {
        connection.send(
            content: data, contentContext: .defaultStream, isComplete: last,
            completion: .contentProcessed { [weak self] error in
                MainActor.assumeIsolated { if self?.received != nil { sent(error == nil) } }
            })
    }

    func close() {
        received = nil
        ended = nil
        connection.stateUpdateHandler = nil
        connection.cancel()
    }
}

/// One connection of an App's server: it reads one request, has it judged,
/// hands it to the App and sends the answer, after which it is closed. So
/// what else a sender wrote is never taken for a request.
@MainActor
final class DeviceHttpConnection {
    private enum Phase {
        case head
        case body(DeviceHttp.LetIn, DeviceHttpServer.LetInBy)
        /// The App works on it; its id once it is known.
        case asks(String?)
        case answers
        /// The answer is out: the sender may take it and hang up.
        case lasts
        case ended
    }

    let from: DeviceHttpIP
    let listening: DeviceHttpServer.Listening
    private let stream: DeviceHttpStream
    private let at: DeviceHttp.Address
    private weak var server: DeviceHttpServer?
    private let connections: DeviceHttpConnections
    private let times: DeviceHttp.Times

    private let head = DeviceHttpHead()
    private var body = Data()
    private var method = ""
    private var phase = Phase.head
    /// The sender said all it has to say.
    private var hungUp = false
    private var moved = ContinuousClock.now
    private var idle: Task<Void, Never>?
    private var deadline: Task<Void, Never>?

    init(
        _ stream: DeviceHttpStream, from: DeviceHttpIP, at: DeviceHttp.Address, server: DeviceHttpServer,
        connections: DeviceHttpConnections, listening: DeviceHttpServer.Listening, times: DeviceHttp.Times
    ) {
        self.stream = stream
        self.from = from
        self.at = at
        self.server = server
        self.connections = connections
        self.listening = listening
        self.times = times
    }

    /// Answers a sender for whom there is no room.
    static func refuse(_ stream: DeviceHttpStream) {
        let full = "HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\ncontent-length: 0\r\n\r\n"
        stream.start(received: { _ in }, ended: { stream.close() })
        stream.send(Data(full.utf8), last: true) { _ in stream.close() }
    }

    func start() {
        limit(times.idle) { $0.finish() }
        idle = Task { [weak self, wait = times.idle] in
            while !Task.isCancelled {
                guard let left = self?.idleLeft(wait) else { return }
                try? await Task.sleep(nanoseconds: UInt64(left * 1_000_000_000))
            }
        }
        server?.whenSure { [weak self] in
            guard let self, case .head = phase else { return }
            moved = .now
            limit(times.idle) { $0.finish() }
            stream.start(received: { [weak self] in self?.received($0) }, ended: { [weak self] in self?.senderEnded() })
        }
    }

    /// The server ended: what the App was asked is refused already, and that
    /// answer may still go out.
    func serverEnded() {
        switch phase {
        case .answers: limit(times.last) { $0.finish() }
        case .lasts, .ended: return
        case .head, .body, .asks: finish()
        }
    }

    // MARK: - The request

    private func received(_ data: Data) {
        moved = .now
        switch phase {
        case .head:
            switch head.read(data) {
            case .more: return
            case .refused(let refused): refuse(refused.status)
            case .head(let head, let body): judge(head, body)
            }
        case .body(let request, let by): take(data, of: request, by)
        case .asks, .answers, .lasts, .ended: return
        }
    }

    private func judge(_ head: DeviceHttp.Head, _ rest: Data) {
        method = head.method
        do {
            guard let server else { throw DeviceHttp.Refused(status: 503) }
            let (judged, by) = try server.judge(head, at: at, by: listening)
            switch judged {
            case .remember(let location, let cookie):
                own(303, [("location", location), ("set-cookie", cookie)], "")
            case .letIn(let request):
                phase = .body(request, by)
                limit(times.request) { $0.refuse(408) }
                if rest.count < request.body, request.headers["expect"]?.lowercased() == "100-continue" {
                    stream.send(Data("HTTP/1.1 100 Continue\r\n\r\n".utf8), last: false) { _ in }
                }
                take(rest, of: request, by)
            }
        } catch {
            refuse((error as? DeviceHttp.Refused)?.status ?? 500)
        }
    }

    private func take(_ data: Data, of request: DeviceHttp.LetIn, _ by: DeviceHttpServer.LetInBy) {
        body.append(data.prefix(request.body - body.count))
        guard body.count == request.body else { return }
        phase = .asks(nil)
        // The app may have stood still since it let this in.
        limit(times.idle) { $0.finish() }
        guard let server else { return refuse(503) }
        server.whenSure { [weak self] in self?.ask(request, by) }
    }

    private func ask(_ request: DeviceHttp.LetIn, _ by: DeviceHttpServer.LetInBy) {
        guard case .asks = phase else { return }
        limit(times.request) { $0.tooLate() }
        let whole = body
        body = Data()
        do {
            guard let server else { throw DeviceHttp.Refused(status: 503) }
            let id = try server.ask(request, body: whole, from: from, letInBy: by, by: listening) { [weak self] answer in
                guard let self, case .asks = self.phase else { return }
                if let answer { self.answer(answer) } else { self.refuse(503) }
            }
            if case .asks = phase { phase = .asks(id) }
        } catch {
            // It may have ended while the server looked at it.
            guard case .asks = phase else { return }
            refuse((error as? DeviceHttp.Refused)?.status ?? 500)
        }
    }

    private func tooLate() {
        if case .asks(let id?) = phase {
            phase = .asks(nil)
            server?.leave(id)
        }
        refuse(504)
    }

    private func senderEnded() {
        hungUp = true
        // Who hangs up while the App works waits for nothing; one that took
        // its answer is done.
        if case .answers = phase { return }
        finish()
    }

    // MARK: - The answer

    /// An answer of Hatch's own, with a word for whoever sees it in a
    /// browser.
    private func refuse(_ status: Int) {
        let word: String
        switch status {
        case 401: word = "This link is not valid, or no longer. Ask for a new one."
        case 503: word = "Not available now. Try again in a moment."
        default: word = Self.reasons[status] ?? ""
        }
        own(status, [("content-type", "text/plain; charset=utf-8")], word)
    }

    private func own(_ status: Int, _ headers: [(name: String, value: String)], _ word: String) {
        let headers = headers + [("cache-control", "no-store"), ("referrer-policy", "same-origin")]
        answer(.init(status: status, headers: headers, body: Data(word.utf8)))
    }

    private func answer(_ answer: DeviceHttp.Answer) {
        phase = .answers
        moved = .now
        limit(times.answer) { $0.finish() }
        // What was asked, and by which way in, is nobody's here.
        DeviceHttpServer.log.info(
            """
            the server of an App answered \(Self.methods.contains(self.method) ? self.method : "a request", privacy: .public) \
            from \(self.from.description, privacy: .private) with \(answer.status)
            """)
        var text = "HTTP/1.1 \(answer.status) \(Self.reasons[answer.status] ?? "")\r\n"
        for (name, value) in answer.headers { text += "\(name): \(value)\r\n" }
        if !answer.headers.contains(where: { $0.name == "date" }) {
            text += "date: \(Self.date.string(from: Date()))\r\n"
        }
        let hasBody = answer.status != 204 && answer.status != 304
        if hasBody { text += "content-length: \(answer.body.count)\r\n" }
        text += "connection: close\r\n\r\n"
        send(Data(text.utf8) + (hasBody && method != "HEAD" ? answer.body : Data()))
    }

    /// Sends `data` piece by piece, so that one that is taken slowly is told
    /// from one that nobody takes.
    private func send(_ data: Data) {
        let piece = data.prefix(64 * 1024)
        let rest = data.dropFirst(piece.count)
        stream.send(piece, last: rest.isEmpty) { [weak self] sent in
            guard let self, case .answers = self.phase else { return }
            guard sent else { return self.finish() }
            self.moved = .now
            guard rest.isEmpty else { return self.send(rest) }
            // Closed with something of the sender's unread, the connection
            // would be reset, and the answer may be lost.
            guard !self.hungUp else { return self.finish() }
            self.phase = .lasts
            self.limit(self.times.last) { $0.finish() }
        }
    }

    // MARK: - Its end

    private func finish() {
        let was = phase
        if case .ended = was { return }
        phase = .ended
        idle?.cancel()
        deadline?.cancel()
        if case .asks(let id?) = was { server?.leave(id) }
        stream.close()
        connections.ended(self)
    }

    /// `late` is called unless the connection moves on within `seconds`.
    private func limit(_ seconds: Double, _ late: @escaping (DeviceHttpConnection) -> Void) {
        deadline?.cancel()
        deadline = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            if !Task.isCancelled, let self { late(self) }
        }
    }

    /// How long nothing may move yet; nil once that was too long.
    private func idleLeft(_ wait: Double) -> Double? {
        // The App's time has a limit of its own.
        if case .asks = phase { return wait }
        let still = moved.duration(to: .now).components
        let left = wait - Double(still.seconds) - Double(still.attoseconds) / 1e18
        if left > 0 { return left }
        finish()
        return nil
    }

    /// The methods the log may have: the sender writes what they like.
    private static let methods: Set<String> = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]

    private static let reasons = [
        200: "OK", 201: "Created", 202: "Accepted", 204: "No Content", 206: "Partial Content",
        301: "Moved Permanently", 302: "Found", 303: "See Other", 304: "Not Modified", 307: "Temporary Redirect",
        308: "Permanent Redirect", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found",
        405: "Method Not Allowed", 408: "Request Timeout", 409: "Conflict", 410: "Gone", 411: "Length Required",
        413: "Payload Too Large", 415: "Unsupported Media Type", 421: "Misdirected Request",
        422: "Unprocessable Entity", 429: "Too Many Requests", 431: "Request Header Fields Too Large",
        500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable",
        504: "Gateway Timeout",
    ]

    private static let date: DateFormatter = {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = TimeZone(identifier: "GMT")
        format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
        return format
    }()
}
