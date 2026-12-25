import CryptoKit
import Foundation
import XCTest

@testable import HatchShellCore

final class PushSignaturesTests: XCTestCase {
    /// The instance checks an answer sent from a notification with
    /// `deviceResponseSignature` (src/server/notifications/responses.ts);
    /// this value is what that function gives for the same inputs.
    func testSignsAnAnswerAsTheInstanceChecksIt() {
        let key = SymmetricKey(data: Data((0..<32).map { UInt8($0) }))
        let body = Data(#"{"answers":{"f":"yes"},"notificationId":"n1"}"#.utf8)
        XCTAssertEqual(
            PushSignatures.response(timestamp: "1700000000000", body: body, key: key),
            "r+wBSlKZ3uqQpVRS48H5abn4drCVgoV0B+NP2Ktac40=")
    }
}

final class PushTapTests: XCTestCase {
    /// A verified tap URL opens a page of an instance in the app, any other
    /// web page or scheme through the system (another app's own links
    /// included), and nothing a document resolves itself.
    func testOpensAVerifiedUrlByWhatItNames() {
        let origin = "https://hatch.example"
        XCTAssertEqual(
            TapAction.of("hatch://agent/c1", origin: origin, allowLoopbackHTTP: false),
            .page(HatchLink(instance: nil, path: "/agent/c1")))
        XCTAssertEqual(
            TapAction.of("https://hatch.example/app/notes#/n/1", origin: origin, allowLoopbackHTTP: false),
            .page(HatchLink(instance: origin, path: "/app/notes#/n/1")))
        XCTAssertEqual(
            TapAction.of("https://docs.example/a", origin: origin, allowLoopbackHTTP: false),
            .outside(URL(string: "https://docs.example/a")!))
        XCTAssertEqual(
            TapAction.of("mailto:a@example.test", origin: origin, allowLoopbackHTTP: false),
            .outside(URL(string: "mailto:a@example.test")!))
        XCTAssertEqual(
            TapAction.of("slack://channel?team=T1&id=C1", origin: origin, allowLoopbackHTTP: false),
            .outside(URL(string: "slack://channel?team=T1&id=C1")!))
        for url in [
            "javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x", "hatch://api/rpc", "file:///etc/hosts",
            "about:blank", "blob:https://hatch.example/1", "no scheme",
        ] {
            XCTAssertEqual(TapAction.of(url, origin: origin, allowLoopbackHTTP: false), TapAction.none, url)
        }
    }

    func testShowsANotificationInFrontAsTheEventAsks() {
        XCTAssertEqual(PushPresentation.of(["hatchEvent": "created"]), .banner)
        XCTAssertEqual(PushPresentation.of(nil), .banner)
        XCTAssertEqual(PushPresentation.of(["hatchEvent": "updated"]), .listOnly)
        XCTAssertEqual(PushPresentation.of(["hatchEvent": "updated", "hatchAlert": true]), .banner)
        XCTAssertEqual(PushPresentation.of(["hatchEvent": "recalled"]), .nothing)
    }

    /// The app made for one App has no page for a notification: the form to
    /// answer one opens in Hatch, also from the notification that says an
    /// answer was not taken.
    func testAnAppMadeForOneAppOpensTheFormInHatch() throws {
        let origin = "https://hatch.example"
        func opens(_ body: [String: Any], _ action: String, standalone: Bool) throws -> HostOpen {
            try XCTUnwrap(PushTap.read(body, allowLoopbackHTTP: false)).opens(action: action, standalone: standalone)
        }
        let push: [String: Any] = ["hatchOrigin": origin, "hatchNotificationId": "n1"]
        let failed = PushReply.failed(notificationId: "n1", origin: origin)
        let tap = "com.apple.UNNotificationDefaultActionIdentifier"
        let form = HostOpen.link(path: "/notifications/log/n1"), notification = HostOpen.push(notificationId: "n1")
        XCTAssertEqual(try opens(push, tap, standalone: true), notification)
        XCTAssertEqual(try opens(push, PushReply.formAction, standalone: true), form)
        XCTAssertEqual(try opens(failed, tap, standalone: true), form)
        for body in [push, failed] {
            XCTAssertEqual(try opens(body, tap, standalone: false), notification)
            XCTAssertEqual(try opens(body, PushReply.formAction, standalone: false), notification)
        }
    }

    func testReadsOnlyATapFromAnInstance() {
        XCTAssertNil(PushTap.read(["hatchOrigin": "http://hatch.example", "hatchNotificationId": "n1"], allowLoopbackHTTP: false))
        XCTAssertNil(PushTap.read(["hatchOrigin": "https://hatch.example", "hatchNotificationId": "../n"], allowLoopbackHTTP: false))
        XCTAssertNil(PushTap.read(["hatchNotificationId": "n1"], allowLoopbackHTTP: false))
        XCTAssertEqual(
            PushTap.read(["hatchOrigin": "http://127.0.0.1:3961", "hatchNotificationId": "n1"], allowLoopbackHTTP: true)?
                .origin, "http://127.0.0.1:3961")
    }
}
