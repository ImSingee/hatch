import XCTest

@testable import HatchAppCore

final class MediaTests: XCTestCase {
    private struct Addresses: Decodable {
        struct Address: Decodable {
            let name: String
            let instance: String?
            let use: [String]
            let value: String
            let expected: String
        }
        struct Redirect: Decodable {
            struct Hop: Decodable {
                let location: String
                let expected: String
            }
            let name: String
            let instance: String?
            let use: String
            let start: String
            let hops: [Hop]
        }
        let addresses: [Address]
        let redirects: [Redirect]
    }

    private static func fixture(_ name: String) throws -> Data {
        try Data(
            contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
                .appendingPathComponent("../../../../fixtures/media/\(name).json"))
    }

    private static func addresses(_ instance: String? = nil) throws -> MediaAddresses {
        try XCTUnwrap(
            MediaAddresses(
                origin: try XCTUnwrap(URL(string: instance ?? "https://hatch.example")), appId: "podcasts"))
    }

    private static func name(_ request: MediaRequest?) -> String { request.map { $0.token ? "token" : "open" } ?? "refused" }

    func testAddressesAndWhereTheTokenGoes() throws {
        let cases = try JSONDecoder().decode(Addresses.self, from: Self.fixture("addresses"))
        XCTAssertFalse(cases.addresses.isEmpty)
        for one in cases.addresses {
            for use in one.use {
                let use = try XCTUnwrap(MediaAddresses.Use(rawValue: use), one.name)
                let request = try Self.addresses(one.instance).request(one.value, as: use)
                XCTAssertEqual(Self.name(request), one.expected, "\(one.name) as \(use)")
            }
        }
        XCTAssertFalse(cases.redirects.isEmpty)
        for one in cases.redirects {
            let addresses = try Self.addresses(one.instance)
            var request = addresses.request(one.start, as: try XCTUnwrap(MediaAddresses.Use(rawValue: one.use)))
            for (index, hop) in one.hops.enumerated() {
                request = addresses.redirect(of: try XCTUnwrap(request, one.name), to: hop.location)
                XCTAssertEqual(Self.name(request), hop.expected, "\(one.name), hop \(index + 1)")
            }
        }
    }

    private func player() throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Self.fixture("player")) as? [String: Any])
    }

    func testWhatPlayTakes() throws {
        let cases = try XCTUnwrap(player()["read"] as? [[String: Any]])
        XCTAssertFalse(cases.isEmpty)
        for one in cases {
            let name = one["name"] as! String
            var args = one["args"] as! [String: Any]
            if let copies = one["copies"] as? Int {
                let item = (args["items"] as! [[String: Any]])[0]
                args["items"] = (1...copies).map { item.merging(["id": String($0)]) { $1 } }
            }
            do {
                let queue = try MediaQueue(args, addresses: Self.addresses())
                let expected = try XCTUnwrap(one["expected"] as? [String: Double], name)
                XCTAssertEqual(
                    ["index": Double(queue.index), "seconds": queue.seconds, "rate": queue.rate], expected, name)
            } catch let error as PlatformError {
                XCTAssertEqual(error.code, one["expected"] as? String, name)
            }
        }
    }

    func testTheQueuesMoves() throws {
        let cases = try XCTUnwrap(player()["moves"] as? [[String: Any]])
        XCTAssertFalse(cases.isEmpty)
        for one in cases {
            let name = one["name"] as! String
            var playback = try Self.playback(one["before"] as! [String: Any])
            let to = one["to"] as? Double
            switch one["do"] as! String {
            case "pause": _ = playback.pause()
            case "resume": _ = playback.resume()
            case "next": _ = playback.next()
            case "previous": _ = playback.previous()
            case "seek": _ = playback.seek(to: to!)
            case "setRate": _ = playback.setRate(to!)
            case "itemEnded": _ = playback.itemEnded()
            case "itemFailed": playback.itemFailed(try XCTUnwrap(Media.Failure(rawValue: one["error"] as! String)))
            default: XCTFail("\(name): an unknown move")
            }
            let expected = one["expected"] as! [String: Any]
            let state = playback.json
            for (key, value) in expected {
                XCTAssertEqual(state[key] as? NSObject, value as? NSObject, "\(name): \(key)")
            }
        }
    }

    /// A queue of three items of 1800 seconds, brought to `state` the way
    /// the player gets there.
    private static func playback(_ state: [String: Any]) throws -> MediaPlayback {
        let items = (0..<3).map { ["id": "\($0)", "path": "/\($0).m4a", "title": "\($0)", "seconds": 1800] as [String: Any] }
        let index = state["index"] as! Int
        let queue = try MediaQueue(
            [
                "items": items, "start": ["id": "\(index)", "seconds": state["seconds"]!], "rate": state["rate"]!,
            ], addresses: addresses())
        var playback = MediaPlayback(queue)
        switch state["status"] as! String {
        case "playing": playback.moves(true)
        case "paused": _ = playback.pause()
        case "ended": _ = playback.itemEnded()
        case "failed": playback.itemFailed(try XCTUnwrap(Media.Failure(rawValue: state["error"] as! String)))
        default: break
        }
        XCTAssertEqual(playback.status.rawValue, state["status"] as? String)
        return playback
    }
}
