import XCTest

@testable import HatchAppCore

final class DeviceCallsTests: XCTestCase {
    private final class Device: DeviceCallHandler, @unchecked Sendable {
        var calls: [DeviceCall] = []
        func call(_ call: DeviceCall) async -> [String: Any] {
            calls.append(call)
            return ["ok": true]
        }
    }

    private func bridge(_ device: Device?) -> HostBridge {
        HostBridge(
            origin: URL(string: "https://hatch.example")!,
            scope: AppScope(appId: "a1", deploymentId: "d1", rpcMethods: [:], hasData: false)!,
            credential: { "token" }, transport: FakeTransport(), shell: nil, device: device)
    }

    func testOnlyAnAppsOwnSessionHasTheCalls() async throws {
        func host(_ grant: String) throws -> [String] {
            let document = try JSONSerialization.jsonObject(with: Data(grant.utf8)) as? [String: Any]
            return try XCTUnwrap(document?["host"] as? [String])
        }
        XCTAssertEqual(try host(HostCalls.grant(device: true)), HostCalls.names + HostCalls.deviceNames)
        for less in [HostCalls.grant(), HostCalls.grant(widget: true), HostCalls.grant(adding: ["hatch.done"])] {
            XCTAssertTrue(Set(try host(less)).isDisjoint(with: HostCalls.deviceNames))
        }
        let (with, without) = (bridge(Device()), bridge(nil))
        XCTAssertEqual(with.hostCalls, HostCalls.names + HostCalls.deviceNames)
        XCTAssertEqual(without.hostCalls, HostCalls.names)
        XCTAssertEqual(with.supports()["device"] as? [String], ["files", "links", "clipboard", "share"])
        XCTAssertEqual(without.supports()["device"] as? [String], [])
        let refused = await without.call("hatch.clipboard.write", ["text": "a"])
        XCTAssertEqual(refused["code"] as? String, "unimplemented")
    }

    func testACallThatAsksForSomethingElseIsRefused() async {
        let device = Device()
        let bridge = bridge(device)
        let refused: [(String, [String: Any])] = [
            ("pick", [:]), ("pick", ["source": "camera"]), ("pick", ["source": "files", "multiple": "yes"]),
            ("pick", ["source": "files", "multiple": 1]), ("pick", ["source": "files", "types": ["csv"]]),
            ("pick", ["source": "files", "types": ["*/*"]]),
            ("pick", ["source": "files", "types": Array(repeating: ".a", count: DeviceCall.maxTypes + 1)]), ("read", [:]),
            ("upload", ["transfer": "t", "id": "f", "path": "/a", "method": "GET"]),
            (
                "upload",
                [
                    "transfer": String(repeating: "x", count: DeviceCall.maxId + 1), "id": "f", "path": "/a",
                    "method": "PUT",
                ]
            ), ("save", ["transfer": "t"]), ("save", ["transfer": "t", "content": ""]),
            ("save", ["transfer": "t", "name": "", "path": "/a"]),
            ("save", ["transfer": "t", "name": "a", "path": "/a", "content": ""]),
            ("save", ["transfer": "t", "name": "a", "content": "no base64!"]), ("cancel", [:]), ("release", ["ids": "f"]),
        ]
        for (name, arguments) in refused {
            let answer = await bridge.call("hatch.files.\(name)", arguments)
            XCTAssertEqual(answer["code"] as? String, "invalid_argument", "\(name) \(arguments)")
        }
        XCTAssertEqual(device.calls, [])
        _ = await bridge.call("hatch.files.pick", ["source": "photos", "types": NSNull(), "videos": true])
        XCTAssertEqual(
            device.calls, [.pick(DevicePick(photos: true, types: ["image/*", "video/*"], multiple: false))])
    }

    func testWhatAnAppShares() async {
        let device = Device()
        let bridge = bridge(device)
        let link = "https://example.com/a"
        for arguments: [String: Any] in [
            ["text": "a", "url": link], ["url": link, "text": NSNull()], ["transfer": "t", "id": "f"],
            ["transfer": "t", "path": "/a"], ["transfer": "t", "name": "a.txt", "content": "YQ=="],
            ["transfer": "t", "name": "report", "type": "application/pdf", "content": "YQ=="],
        ] { _ = await bridge.call("hatch.share.open", arguments) }
        XCTAssertEqual(
            device.calls,
            [
                .share(text: "a", url: URL(string: link)), .share(text: nil, url: URL(string: link)),
                .sharePicked(transfer: "t", id: "f"), .shareFile(transfer: "t", from: .backend("/a"), name: nil),
                .shareFile(transfer: "t", from: .content(Data("a".utf8)), name: "a.txt"),
                .shareFile(transfer: "t", from: .content(Data("a".utf8), type: "application/pdf"), name: "report"),
            ])
        for (arguments, code) in [
            ([:], "invalid_argument"), (["text": ""], "invalid_argument"), (["id": "f"], "invalid_argument"),
            (["text": "a", "transfer": "t", "id": "f"], "invalid_argument"),
            (["transfer": "t", "id": "f", "path": "/a"], "invalid_argument"),
            (["transfer": "t", "content": ""], "invalid_argument"), (["url": "mailto:a@example.com"], "not_allowed"),
            (["url": "file:///a"], "not_allowed"),
            (["text": String(repeating: "a", count: DeviceCall.maxText + 1)], "too_large"),
        ] as [([String: Any], String)] {
            let answer = await bridge.call("hatch.share.open", arguments)
            XCTAssertEqual(answer["code"] as? String, code)
        }
        XCTAssertEqual(device.calls.count, 6)
    }

    func testWhatIsTooLargeIsRefused() async {
        let bridge = bridge(Device())
        func code(_ name: String, _ arguments: [String: Any]) async -> String? {
            await bridge.call(name, arguments)["code"] as? String
        }
        func content(_ size: Int) -> [String: Any] {
            ["transfer": "t", "name": "a", "content": Data(count: size).base64EncodedString()]
        }
        let text = String(repeating: "é", count: DeviceCall.maxText)
        let codes = [
            await code("hatch.files.save", content(DeviceCall.maxContent)),
            await code("hatch.files.save", content(DeviceCall.maxContent + 1)),
            await code("hatch.clipboard.write", ["text": text]),
            // An astral character counts as the two units it is elsewhere.
            await code("hatch.clipboard.write", ["text": String(text.dropLast()) + "😀"]),
        ]
        XCTAssertEqual(codes, [nil, "too_large", nil, "too_large"])
    }

    func testLinks() throws {
        struct Links: Decodable { let opens: [String], refused: [String] }
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../fixtures/device/links.json")
        let links = try JSONDecoder().decode(Links.self, from: Data(contentsOf: file))
        XCTAssertFalse(links.opens.isEmpty || links.refused.isEmpty)
        for link in links.opens { XCTAssertEqual(DeviceCall.link(link)?.absoluteString, link) }
        for link in links.refused { XCTAssertNil(DeviceCall.link(link), link) }
        let start = "https://example.com/"
        let edge = start + String(repeating: "a", count: DeviceCall.maxLink - start.count)
        XCTAssertNotNil(DeviceCall.link(edge))
        XCTAssertNil(DeviceCall.link(edge + "a"))
    }
}
