import CryptoKit
import Foundation
import UserNotifications
import XCTest

@testable import HatchShellCore

/// The extension decrypts a push and signs what a tap may open and what
/// may be answered from the notification; the app reads those fields and
/// checks the signatures with the same key (`PushTap`, `PushReply`).
final class NotificationServiceTests: XCTestCase {
    private let kid = "kid-0123456789"
    private let key = SymmetricKey(data: Data((0..<32).map { UInt8($0) }))

    private func push(_ message: [String: Any], key sealing: SymmetricKey? = nil) throws -> UNNotificationContent {
        let plain = try JSONSerialization.data(withJSONObject: message)
        let box = try AES.GCM.seal(plain, using: sealing ?? key, authenticating: Data("hatch-push-v1|\(kid)".utf8))
        let content = UNMutableNotificationContent()
        content.title = "Hatch"
        content.userInfo = ["h": ["v": 1, "kid": kid, "c": box.combined!.base64EncodedString()]]
        return content
    }

    private var message: [String: Any] {
        [
            "v": 1, "id": "n1", "o": "https://Hatch.Example", "t": "Deploy finished", "b": "All green",
            "s": "Builds", "k": "Release", "g": "g1", "at": "2026-12-21T00:00:00Z", "r": 3,
            "u": "hatch://agent/c1", "ao": true,
            "q": ["m": "b", "f": "choice", "a": [["i": "yes", "l": "Yes"], ["i": "no", "l": "No"]]],
        ]
    }

    func testATapAndAReplyTheExtensionSignedAreTakenByTheApp() throws {
        let opened = try XCTUnwrap(NotificationService.open(try push(message), key: { $0 == self.kid ? self.key : nil }))
        let body = try XCTUnwrap(opened.1.userInfo["body"] as? [String: Any])
        XCTAssertEqual(opened.1.title, "Deploy finished")

        let tap = try XCTUnwrap(PushTap.read(body, allowLoopbackHTTP: false))
        XCTAssertEqual(tap.origin, "https://hatch.example")
        XCTAssertEqual(tap.notificationId, "n1")
        let record = PushRecord(kid: kid, key: key.withUnsafeBytes { Data($0) })
        XCTAssertEqual(tap.verifiedURL(record: record), "hatch://agent/c1")
        // Another key for the instance, or another kid, verifies nothing.
        XCTAssertNil(tap.verifiedURL(record: PushRecord(kid: kid, key: Data(repeating: 7, count: 32))))
        XCTAssertNil(tap.verifiedURL(record: PushRecord(kid: "kid-other-000", key: record.key)))
        // It came from the instance: the app may switch to it unasked.
        XCTAssertTrue(tap.isVerified(record: record))
        XCTAssertFalse(tap.isVerified(record: PushRecord(kid: kid, key: Data(repeating: 7, count: 32))))
        XCTAssertFalse(tap.isVerified(record: nil))
        // So with no URL to open.
        var plain = message
        plain["u"] = nil
        plain["ao"] = nil
        let bare = try XCTUnwrap(NotificationService.open(try push(plain), key: { _ in self.key }))
        let bareTap = try XCTUnwrap(PushTap.read(bare.1.userInfo["body"] as? [String: Any], allowLoopbackHTTP: false))
        XCTAssertNil(bareTap.autoOpen)
        XCTAssertTrue(bareTap.isVerified(record: record))

        let reply = try XCTUnwrap(
            PushReply.make(
                action: "hatch.reply.option.yes", text: nil, body: body, category: opened.1.categoryIdentifier,
                now: Date(timeIntervalSince1970: 1_700_000_000), key: { $0 == self.kid ? self.key : nil }))
        XCTAssertEqual(reply.request.url?.absoluteString, "https://Hatch.Example/api/notifications/device-response")
        let sent = try JSONSerialization.jsonObject(with: reply.request.httpBody!) as! [String: Any]
        XCTAssertEqual(sent["answers"] as? [String: String], ["choice": "yes"])
        XCTAssertEqual(sent["revision"] as? Int, 3)
    }

    func testFieldsWrittenWithoutTheExtensionOpenOnlyTheNotification() throws {
        // A push that skipped the extension carries the same fields, with
        // signatures it could not make.
        let body: [String: Any] = [
            "hatchOrigin": "https://hatch.example", "hatchNotificationId": "n1", "hatchUrl": "https://evil.example",
            "hatchAutoOpenUrl": true, "hatchKid": kid, "hatchTapMac": Data(repeating: 1, count: 32).base64EncodedString(),
            "hatchReplyField": "choice", "hatchReplyMac": Data(repeating: 2, count: 32).base64EncodedString(),
        ]
        let tap = try XCTUnwrap(PushTap.read(body, allowLoopbackHTTP: false))
        XCTAssertNil(tap.verifiedURL(record: PushRecord(kid: kid, key: key.withUnsafeBytes { Data($0) })))
        var forged = body
        forged["hatchOpenMac"] = Data(repeating: 3, count: 32).base64EncodedString()
        XCTAssertFalse(
            try XCTUnwrap(PushTap.read(forged, allowLoopbackHTTP: false)).isVerified(
                record: PushRecord(kid: kid, key: key.withUnsafeBytes { Data($0) })))
        XCTAssertNil(
            PushReply.make(
                action: "hatch.reply.option.yes", text: nil, body: body, category: "hatch.reply.n1", now: Date(),
                key: { _ in self.key }))
        // And a push sealed with another key does not open at all.
        XCTAssertNil(
            NotificationService.open(
                try push(message, key: SymmetricKey(size: .bits256)), key: { $0 == self.kid ? self.key : nil }))
    }
}
