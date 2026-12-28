import Foundation
import Network

/// A web server on this Mac for what an App plays, sends and saves.
final class MediaServer: @unchecked Sendable {
    struct Request {
        let method: String
        let path: String
        let headers: [String: String]
        let body: Data
        var token: String? { headers["authorization"] }
    }
    struct Answer {
        var status = 200
        var headers: [String: String] = [:]
        var body = Data()
        /// Ends the connection once this many bytes of the body are sent, and
        /// the client had the time to take them: a reset throws away what it
        /// has not read yet.
        var dropsAfter: Int?
        /// Sends nothing more once this many bytes of the body are sent, and
        /// leaves the connection open.
        var standsAfter: Int?
        /// Bytes a second; as fast as it goes when nil.
        var pace: Int?
        /// How long it takes to answer, in seconds.
        var after: TimeInterval = 0
        /// Takes what still comes of the request, and closes with the client.
        var drains = false
    }

    private let listener: NWListener
    private let queue = DispatchQueue(label: "media-server")
    private var connections: [NWConnection] = []
    private var _requests: [Request] = []
    private var _answer: (Request) -> Answer = { _ in Answer(status: 404) }
    var answer: (Request) -> Answer {
        get { queue.sync { _answer } }
        set { queue.sync { _answer = newValue } }
    }

    init() throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
    }

    var requests: [Request] { queue.sync { _requests } }

    private var _answersEarly = false
    /// Answers without what follows the headers.
    var answersEarly: Bool {
        get { queue.sync { _answersEarly } }
        set { queue.sync { _answersEarly = newValue } }
    }

    func start() async -> Int {
        await withCheckedContinuation { started in
            listener.stateUpdateHandler = { [listener] in
                if case .ready = $0 { started.resume(returning: Int(listener.port!.rawValue)) }
            }
            listener.newConnectionHandler = { [weak self] connection in
                guard let self else { return }
                connections.append(connection)
                connection.start(queue: queue)
                read(connection, Data())
            }
            listener.start(queue: queue)
        }
    }

    func stop() {
        listener.cancel()
        drop()
    }

    /// Ends every connection at once.
    func drop() {
        queue.sync {
            for connection in connections { connection.forceCancel() }
            connections = []
        }
    }

    private func read(_ connection: NWConnection, _ before: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, done, error in
            guard let self else { return }
            guard let data, error == nil else { return }
            let all = before + data
            guard let end = all.range(of: Data("\r\n\r\n".utf8)) else {
                if !done { read(connection, all) }
                return
            }
            let lines = String(decoding: all[..<end.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
            var headers: [String: String] = [:]
            for line in lines.dropFirst() {
                let parts = line.split(separator: ":", maxSplits: 1)
                headers[parts[0].lowercased()] = parts[1].trimmingCharacters(in: .whitespaces)
            }
            let body = all[end.upperBound...]
            guard _answersEarly || body.count >= Int(headers["content-length"] ?? "") ?? 0 else { return read(connection, all) }
            let start = lines[0].split(separator: " ")
            let request = Request(method: String(start[0]), path: String(start[1]), headers: headers, body: Data(body))
            _requests.append(request)
            let answer = _answer(request)
            guard answer.after > 0 else { return send(answer, on: connection) }
            queue.asyncAfter(deadline: .now() + answer.after) { self.send(answer, on: connection) }
        }
    }

    private func drain(_ connection: NWConnection) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] _, _, done, error in
            if done || error != nil { connection.cancel() } else { self?.drain(connection) }
        }
    }

    private func send(_ answer: Answer, on connection: NWConnection) {
        var head = "HTTP/1.1 \(answer.status) x\r\ncontent-length: \(answer.body.count)\r\nconnection: close\r\n"
        for (name, value) in answer.headers { head += "\(name): \(value)\r\n" }
        connection.send(content: Data((head + "\r\n").utf8), completion: .contentProcessed { _ in })
        if let stands = answer.standsAfter {
            return connection.send(
                content: answer.body.prefix(stands), contentContext: .defaultMessage, isComplete: false,
                completion: .contentProcessed { _ in })
        }
        if answer.drains {
            connection.send(content: answer.body, completion: .contentProcessed { _ in })
            return drain(connection)
        }
        let body = answer.dropsAfter.map { answer.body.prefix($0) } ?? answer.body
        let lingers = (answer.dropsAfter ?? 0) > 0 ? 0.5 : 0
        stream(Data(body), pace: answer.pace, lingers: lingers, on: connection)
    }

    private func stream(_ body: Data, pace: Int?, lingers: TimeInterval, on connection: NWConnection) {
        let size = pace.map { max(1, $0 / 20) } ?? body.count
        let part = body.prefix(size)
        let rest = Data(body.dropFirst(size))
        connection.send(
            content: part, contentContext: .defaultMessage, isComplete: rest.isEmpty,
            completion: .contentProcessed { [weak self] error in
                guard let self, error == nil else { return }
                guard !rest.isEmpty else {
                    guard lingers > 0 else { return connection.cancel() }
                    return queue.asyncAfter(deadline: .now() + lingers) { connection.cancel() }
                }
                queue.asyncAfter(deadline: .now() + 0.05) { self.stream(rest, pace: pace, lingers: lingers, on: connection) }
            })
    }

    /// `file`, or the range of it that was asked for.
    static func ranged(_ file: Data, _ request: Request, type: String = "audio/wav") -> Answer {
        guard let range = request.headers["range"]?.dropFirst("bytes=".count).split(separator: "-"),
            let start = range.first.flatMap({ Int($0) })
        else { return Answer(headers: ["content-type": type], body: file) }
        let end = range.count > 1 ? min(Int(range[1])!, file.count - 1) : file.count - 1
        return Answer(
            status: 206,
            headers: ["content-type": type, "content-range": "bytes \(start)-\(end)/\(file.count)"],
            body: file[start...end])
    }

    /// A WAV file of silence, 16000 bytes a second.
    static func silence(seconds: Double) -> Data {
        let size = Int(seconds * 16000)
        func number(_ value: Int, _ bytes: Int) -> Data {
            Data((0..<bytes).map { UInt8(truncatingIfNeeded: value >> ($0 * 8)) })
        }
        var file = Data("RIFF".utf8) + number(36 + size, 4) + Data("WAVEfmt ".utf8)
        // 16-bit PCM, one channel, 8000 samples a second.
        for (value, bytes) in [(16, 4), (1, 2), (1, 2), (8000, 4), (16000, 4), (2, 2), (16, 2)] {
            file += number(value, bytes)
        }
        return file + Data("data".utf8) + number(size, 4) + Data(count: size)
    }
}
