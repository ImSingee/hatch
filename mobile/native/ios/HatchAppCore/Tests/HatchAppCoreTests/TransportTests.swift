#if canImport(Network)
    import Foundation
    import Network
    import XCTest

    @testable import HatchAppCore

    /// `URLSessionTransport` against a server on this machine.
    final class TransportTests: XCTestCase {
        /// Answers every request with a body of `size` bytes, or without
        /// `size` one that never ends, and counts what it sent.
        private final class Server: @unchecked Sendable {
            private let listener: NWListener
            private let lock = NSLock()
            private var _sent = 0
            private let size: Int?
            var sent: Int { lock.withLock { _sent } }

            init(size: Int?) throws {
                self.size = size
                let parameters = NWParameters.tcp
                parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
                listener = try NWListener(using: parameters)
            }

            func start() async -> URL {
                await withCheckedContinuation { ready in
                    listener.stateUpdateHandler = { [listener] state in
                        if case .ready = state {
                            listener.stateUpdateHandler = nil
                            ready.resume()
                        }
                    }
                    listener.newConnectionHandler = { [weak self] connection in
                        connection.start(queue: .global())
                        connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { _, _, _, _ in
                            let length = self?.size.map { "Content-Length: \($0)\r\n" } ?? ""
                            let head = "HTTP/1.1 200 OK\r\nConnection: close\r\nETag: \"1\"\r\n\(length)\r\n"
                            connection.send(content: Data(head.utf8), completion: .contentProcessed { _ in
                                self?.sendBody(connection)
                            })
                        }
                    }
                    listener.start(queue: .global())
                }
                return URL(string: "http://127.0.0.1:\(listener.port!.rawValue)/")!
            }

            private func sendBody(_ connection: NWConnection) {
                let count = min(16_384, size.map { $0 - sent } ?? .max)
                guard count > 0 else { return connection.cancel() }
                connection.send(content: Data(repeating: 0x20, count: count), completion: .contentProcessed { [weak self] error in
                    guard let self, error == nil else { return connection.cancel() }
                    self.lock.withLock { self._sent += count }
                    self.sendBody(connection)
                })
            }

            func stop() { listener.cancel() }
        }

        func testStopsReadingAnAnswerLargerThanTheRequestTakes() async throws {
            let endless = try Server(size: nil)
            defer { endless.stop() }
            let request = HTTPRequest(method: "GET", url: await endless.start(), maxBody: 100_000)
            do {
                _ = try await URLSessionTransport().send(request)
                XCTFail("an endless answer ended")
            } catch {
                XCTAssertEqual(error as? TransportError, .bodyTooLarge)
            }
        }

        func testReadsAnAnswerOfTheLargestSize() async throws {
            let server = try Server(size: 100_000)
            defer { server.stop() }
            let url = await server.start()
            let response = try await URLSessionTransport().send(
                HTTPRequest(method: "GET", url: url, maxBody: 100_000))
            XCTAssertEqual(response.body.count, 100_000)
            XCTAssertEqual(response.headers["etag"], "\"1\"")
        }
    }
#endif
