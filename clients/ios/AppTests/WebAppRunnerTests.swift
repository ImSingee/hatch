import HatchShellCore
import Network
import XCTest

@testable import Hatch

/// What the UI is told when the first page of a web App's view, or of an
/// instance page's, does not come: in the real web view, against an
/// instance on loopback.
@MainActor
final class WebAppRunnerTests: XCTestCase {
    private static let page = "/api/app/a1/web/"

    /// Only a page of the instance can be one it does not have; an App
    /// without its page is still there.
    func testAMissingPageIsNotAMissingApp() async throws {
        let app = try await code(opening: Self.page, scope: { .app(target: $0) }, status: 404)
        XCTAssertEqual(app, AppOpenFailure.packageUnavailable)
        let gone = try await code(opening: "/settings/gone", scope: { _ in .pages }, status: 404)
        XCTAssertEqual(gone, AppOpenFailure.notFound)
        let down = try await code(opening: "/settings", scope: { _ in .pages }, status: 503)
        XCTAssertEqual(down, AppOpenFailure.packageUnavailable)
    }

    /// The code the open fails with when the instance answers `path` with
    /// `status`, once the view is signed in.
    private func code(
        opening path: String, scope: (String) -> WebSurface.Scope, status: Int
    ) async throws -> String? {
        let instance = try await LoopbackInstance(answering: path, with: status)
        defer { instance.close() }
        let origin = instance.origin
        let handoff = try XCTUnwrap(
            WebHandoff(
                origin: origin, url: origin + WebHandoff.consumePath, ticket: String(repeating: "a", count: 43),
                expiresAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(60)),
                completionUrl: origin + WebHandoff.completionPath))
        let runner = WebAppRunner(
            origin: origin, handoff: handoff, scope: scope(path), page: origin + path, end: { _ in },
            openOutside: { _ in }, openLink: { _ in })
        let window = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first }.first)
        runner.view.frame = window.bounds
        window.addSubview(runner.view)
        defer { runner.stop() }
        do {
            try await runner.start()
            return nil
        } catch let failure as AppOpenFailure {
            XCTAssertTrue(instance.asked.contains(path), "\(instance.asked)")
            return failure.code
        }
    }
}

/// An instance on loopback that takes the sign-in and has one more page.
private final class LoopbackInstance: @unchecked Sendable {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "loopback-instance")
    private let page: (path: String, status: Int)
    private var paths: [String] = []

    var origin: String { "http://127.0.0.1:\(listener.port!.rawValue)" }
    /// The paths it was asked for.
    var asked: [String] { queue.sync { paths } }

    init(answering path: String, with status: Int) async throws {
        page = (path, status)
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { [weak self] in self?.serve($0) }
        try await withCheckedThrowingContinuation { (ready: CheckedContinuation<Void, Error>) in
            listener.stateUpdateHandler = { [listener] state in
                switch state {
                case .ready: ready.resume()
                case .failed(let error): ready.resume(throwing: error)
                default: return
                }
                listener.stateUpdateHandler = nil
            }
            listener.start(queue: queue)
        }
    }

    func close() { listener.cancel() }

    private func serve(_ connection: NWConnection) {
        connection.start(queue: queue)
        read(connection, Data())
    }

    /// Answers once the whole request is in: its head, and the body of the
    /// sign-in's POST.
    private func read(_ connection: NWConnection, _ before: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, ended, error in
            guard let self, let data, error == nil else { return connection.cancel() }
            let request = before + data
            guard let head = request.range(of: Data("\r\n\r\n".utf8)) else {
                return ended ? connection.cancel() : self.read(connection, request)
            }
            let lines = String(decoding: request[..<head.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
            let length = lines.first { $0.lowercased().hasPrefix("content-length:") }
                .flatMap { Int($0.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)) } ?? 0
            if request.count - request.distance(from: request.startIndex, to: head.upperBound) < length, !ended {
                return self.read(connection, request)
            }
            let path = lines[0].split(separator: " ").dropFirst().first.map(String.init) ?? ""
            self.paths.append(path)
            connection.send(
                content: Data(self.answer(path).utf8), completion: .contentProcessed { _ in connection.cancel() })
        }
    }

    private func answer(_ path: String) -> String {
        let (status, location): (Int, String) =
            switch path {
            case WebHandoff.consumePath: (303, "Location: \(WebHandoff.completionPath)\r\n")
            case WebHandoff.completionPath: (200, "")
            case page.path: (page.status, "")
            default: (404, "")
            }
        let body = "<p>\(status)"
        return "HTTP/1.1 \(status) X\r\nContent-Type: text/html\r\n\(location)Content-Length: \(body.utf8.count)\r\n"
            + "Connection: close\r\n\r\n\(body)"
    }
}
