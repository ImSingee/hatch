import CryptoKit
import XCTest

@testable import HatchShellCore

/// What is let in and out, by the cases every client has
/// (`clients/phone-core/fixtures/device-http`). No test of the server listens on
/// an address others can reach: only on 127.0.0.1.
@MainActor
final class DeviceHttpChecksTests: XCTestCase {
    private func fixture(_ name: String) throws -> [String: Any] {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../clients/phone-core/fixtures/device-http/\(name).json")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    }

    private func bytes(_ body: Any?) -> Data {
        if let text = body as? String { return Data(text.utf8) }
        return (body as? [String: String]).flatMap { Data(base64Encoded: $0["base64"]!) } ?? Data()
    }

    func testItLetsInWhatEveryClientLetsInAndNothingElse() async throws {
        let shared = try fixture("requests")
        let ip = (shared["address"] as! String).split(separator: ".").map { UInt8($0)! }
        let at = DeviceHttp.Address(
            ip: DeviceHttpIP(ip[0], ip[1], ip[2], ip[3]), port: UInt16(shared["port"] as! Int))
        let from = DeviceHttpIP(192, 168, 1, 40)
        for one in shared["cases"] as! [[String: Any]] {
            var lines = one["head"] as! [String]
            if let pads = one["repeat"] as? [String: Int] {
                lines += (0..<pads["times"]!).map { "X-Pad-\($0): " + String(repeating: "a", count: pads["length"]!) }
            }
            let sent = Data((lines.joined(separator: "\r\n") + "\r\n\r\n").utf8) + bytes(one["body"])
            let access = one["access"] as? String ?? "link"
            let expected = one["expect"] as! [String: Any]
            // However it comes in: at once, or byte by byte.
            for step in [sent.count, 1] {
                let name = "\(one["name"]!), \(step) at once"
                let device = try ServedApp(entries: ["app1": ["key": shared["key"]!]])
                device.answers = { _ in .init(status: 200, headers: [], body: Data("yes".utf8)) }
                let pipe = Pipe()
                try await device.server.start(.init(access: .init(rawValue: access)!), over: pipe, at: at, from: from)
                var rest = sent
                while !rest.isEmpty, pipe.answered == nil {
                    pipe.received?(Data(rest.prefix(step)))
                    rest = Data(rest.dropFirst(step))
                }
                let answer = try XCTUnwrap(pipe.answered, name)
                XCTAssertEqual(answer.status, expected["status"] as? Int, name)
                for (header, value) in expected["headers"] as? [String: String] ?? [:] {
                    XCTAssertEqual(answer.headers[header], [value], "\(name): \(header)")
                }
                let heard = device.requests.map { request -> NSDictionary in
                    var request = request
                    XCTAssertEqual(request.removeValue(forKey: "from") as? String, from.description, name)
                    XCTAssertEqual(request.removeValue(forKey: "access") as? String, access, name)
                    request.removeValue(forKey: "requestId")
                    return request as NSDictionary
                }
                XCTAssertEqual(heard, (expected["heard"] as? NSDictionary).map { [$0] } ?? [], name)
            }
        }
    }

    func testItLetsOutOfAnAnswerWhatEveryClientLetsOut() throws {
        for one in try fixture("answers")["cases"] as! [[String: Any]] {
            let name = one["name"] as! String
            let expected = one["expect"] as! [String: Any]
            let answer = try? DeviceHttp.answer(one["given"] as! [String: Any])
            XCTAssertEqual(answer == nil, expected["refused"] as? Bool ?? false, name)
            guard let answer else { continue }
            XCTAssertEqual(answer.status, expected["status"] as? Int, name)
            for (header, values) in expected["headers"] as? [String: [String]] ?? [:] {
                XCTAssertEqual(answer.headers.filter { $0.name == header }.map(\.value), values, "\(name): \(header)")
            }
            for header in expected["without"] as? [String] ?? [] {
                XCTAssertFalse(answer.headers.contains { $0.name == header }, "\(name): \(header)")
            }
            XCTAssertEqual(answer.body.base64EncodedString(), expected["body"] as? String, name)
        }
        let long = String(repeating: "a", count: DeviceHttp.maxAnswer + 1)
        XCTAssertThrowsError(try DeviceHttp.answer(["status": 200, "body": long]))
    }

    /// Lengths no number holds, bytes that are no text, and whatever else a
    /// sender makes up: it is refused, or waited for, and nothing stops.
    func testWhateverComesInIsReadOrRefused() {
        let head = "Host: 192.168.1.7:8421\r\n"
        let at = DeviceHttp.Address(ip: DeviceHttpIP(192, 168, 1, 7), port: 8421)
        func status(_ sent: Data) -> Int? {
            switch DeviceHttpHead().read(sent) {
            case .more: return nil
            case .refused(let refused): return refused.status
            case .head(let head, _):
                do {
                    _ = try DeviceHttp.judge(head, at: at, access: .open, key: "key")
                    return 200
                } catch { return (error as? DeviceHttp.Refused)?.status }
            }
        }
        for (request, expected) in [
            ("POST / HTTP/1.1\r\n\(head)Content-Length: 9223372036854775808\r\n\r\n", 413),
            ("POST / HTTP/1.1\r\n\(head)Content-Length: 99999999999999999999999\r\n\r\n", 400),
            ("GET / HTTP/1.0\r\n\(head)\r\n", 200), ("GET / HTTP/2.0\r\n\(head)\r\n", 400),
            ("GET / HTTP/0.9\r\n\(head)\r\n", 400), ("GET /é HTTP/1.1\r\n\(head)\r\n", 400),
            ("GET /a\u{0}b HTTP/1.1\r\n\(head)\r\n", 400), ("GET / HTTP/1.1\r\n\(head)X: a\r\n b\r\n\r\n", 400),
            ("FOO / HTTP/1.1\r\n\(head)\r\n", 400),
            ("POST / HTTP/1.1\r\n\(head)Content-Length: 3\r\nContent-Length: 3\r\n\r\nabc", 400),
            ("GET / HTTP/1.1\n\(head)\r\n", 400), ("\r\n\r\n", nil), ("G", nil),
            (String(repeating: "\r\n", count: 20_000), 431),
        ] as [(String, Int?)] {
            XCTAssertEqual(status(Data(request.utf8)), expected, String(request.prefix(80)))
        }

        var random = Seeded(state: 7)
        let whole = Array("POST /a?key=k&b=1 HTTP/1.1\r\n\(head)Cookie: a=1; b\r\nContent-Length: 3\r\n\r\nabc".utf8)
        for _ in 0..<20_000 {
            var bytes = whole
            for _ in 0..<Int.random(in: 1...6, using: &random) {
                let at = Int.random(in: 0..<bytes.count, using: &random)
                switch Int.random(in: 0..<3, using: &random) {
                case 0: bytes[at] = .random(in: .min ... .max, using: &random)
                case 1: bytes.remove(at: at)
                default: bytes.insert(contentsOf: bytes[at...].prefix(20), at: at)
                }
            }
            _ = status(Data(bytes))
        }
    }

    /// The parser is the release its README names, unchanged.
    func testTheParserIsTheReleasesOwn() throws {
        let folder = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../Sources/CLLHTTP")
        let sums = try String(contentsOf: folder.appendingPathComponent("checksums.txt"), encoding: .utf8)
        let lines = sums.split(separator: "\n").map { $0.components(separatedBy: "  ") }
        XCTAssertEqual(lines.count, 5)
        for line in lines {
            let sum = SHA256.hash(data: try Data(contentsOf: folder.appendingPathComponent(line[1])))
            XCTAssertEqual(sum.map { String(format: "%02x", $0) }.joined(), line[0], line[1])
        }
    }
}

private struct Seeded: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
        state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
        return state ^ state >> 31
    }
}
