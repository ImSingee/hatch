import CryptoKit
import Foundation
import HatchAppCore

/// What a Hatch notification the user opened carries, as the Notification
/// Service Extension writes it after decrypting the push
/// (`clients/ios/NotificationService`; `pushTap` in
/// `mobile/src/core/push.ts`). A push that never passed the extension can
/// carry the same fields, so the instance and notification id are taken on
/// their word only to open the notification there after asking; switching
/// without asking, the URL a tap opens and a reply sent from the
/// notification need this device's signature over them.
public struct PushTap: Equatable, Sendable {
    public let origin: String
    public let notificationId: String
    /// The sender asked for this URL to open on tap, with the extension's
    /// signature over it.
    public let autoOpen: AutoOpen?
    /// It says that an answer from a notification was not taken
    /// (`PushReply.failed`), and to open it to answer.
    let answerFailed: Bool
    /// The extension's signature over the origin (as signed) and id.
    let opened: (signedOrigin: String, kid: String, mac: String)?

    public struct AutoOpen: Equatable, Sendable {
        public let url: String
        /// The origin as the extension signed it (before it was normalized).
        public let signedOrigin: String
        public let kid: String
        public let mac: String
    }

    /// Reads a notification's `body` dictionary; nil for one that is not a
    /// Hatch notification from an instance this build takes.
    public static func read(_ body: [String: Any]?, allowLoopbackHTTP: Bool) -> PushTap? {
        guard let body, let rawOrigin = body["hatchOrigin"] as? String,
            let id = body["hatchNotificationId"] as? String,
            id.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil,
            let origin = InstanceOrigin.normalize(rawOrigin), allowLoopbackHTTP || origin.hasPrefix("https://")
        else { return nil }
        var autoOpen: AutoOpen?
        if body["hatchAutoOpenUrl"] as? Bool == true, let url = body["hatchUrl"] as? String,
            let kid = body["hatchKid"] as? String, let mac = body["hatchTapMac"] as? String
        {
            autoOpen = AutoOpen(url: url, signedOrigin: rawOrigin, kid: kid, mac: mac)
        }
        var opened: (String, String, String)?
        if let kid = body["hatchKid"] as? String, let mac = body["hatchOpenMac"] as? String {
            opened = (rawOrigin, kid, mac)
        }
        return PushTap(
            origin: origin, notificationId: id, autoOpen: autoOpen,
            answerFailed: body["hatchAnswerFailed"] as? Bool == true, opened: opened)
    }

    public static func == (a: PushTap, b: PushTap) -> Bool {
        a.origin == b.origin && a.notificationId == b.notificationId && a.autoOpen == b.autoOpen
            && a.answerFailed == b.answerFailed
            && a.opened?.signedOrigin == b.opened?.signedOrigin && a.opened?.kid == b.opened?.kid
            && a.opened?.mac == b.opened?.mac
    }

    /// What `action` on the notification opens. The app made for one App
    /// (`standalone`) has no page for a notification and only comes to the
    /// front; the form to answer one is on its page, which Hatch has.
    public func opens(action: String, standalone: Bool) -> HostOpen {
        let form = action == PushReply.formAction || answerFailed
        return standalone && form
            ? .link(path: "/notifications/log/\(notificationId)") : .push(notificationId: notificationId)
    }

    /// Whether the extension decrypted this push with the key this device
    /// keeps for the instance (`record`): it came from that instance.
    public func isVerified(record: PushRecord?) -> Bool {
        guard let opened, let record, record.kid == opened.kid else { return false }
        return PushSignatures.isValidOpen(
            mac: opened.mac, origin: opened.signedOrigin, id: notificationId, key: SymmetricKey(data: record.key))
    }

    /// The URL to open, once the key this device keeps for the instance
    /// (`record`) signed it: only the extension, after decrypting the
    /// sender's push, can.
    public func verifiedURL(record: PushRecord?) -> String? {
        guard let autoOpen, let record, record.kid == autoOpen.kid,
            PushSignatures.isValidTap(
                mac: autoOpen.mac, origin: autoOpen.signedOrigin, id: notificationId, url: autoOpen.url,
                key: SymmetricKey(data: record.key))
        else { return nil }
        return autoOpen.url
    }
}

/// How a verified tap URL opens (`notificationUrlAction` in
/// `mobile/src/core/deep-link.ts`).
public enum TapAction: Equatable, Sendable {
    /// A page of an instance: a `hatch:` link, or the sender's own address.
    case page(HatchLink)
    /// Any other web page or scheme, through the system.
    case outside(URL)
    /// Nothing opens: the notification itself does.
    case none

    public static func of(_ url: String, origin: String, allowLoopbackHTTP: Bool) -> TapAction {
        if HatchLinks.isLink(url) {
            return HatchLinks.parse(url, allowLoopbackHTTP: allowLoopbackHTTP).map { .page($0) } ?? .none
        }
        if let page = HatchLinks.instanceAddress(url, origin: origin) { return .page(page) }
        // Schemes a document resolves itself (javascript:, data:, …) open
        // nothing; the rest (`mailto:`, another app's `someapp://`) leave
        // for the system.
        guard url.utf8.count <= 8192, let parsed = URL(string: url),
            let scheme = parsed.scheme?.lowercased(), !scheme.isEmpty, !WebSurface.documentSchemes.contains(scheme)
        else { return .none }
        return .outside(parsed)
    }
}

/// The signatures the extension and the app share with each other, and the
/// one the instance checks (`deviceResponseSignature` in
/// `src/server/notifications/responses.ts`).
public enum PushSignatures {
    /// `tapSignature` of the extension.
    public static func isValidTap(mac: String, origin: String, id: String, url: String, key: SymmetricKey) -> Bool {
        isValid(mac, info: "hatch-tap-v1", fields: [origin, id, url], key: key)
    }

    /// `openSignature` of the extension: the push decrypted with the key.
    public static func isValidOpen(mac: String, origin: String, id: String, key: SymmetricKey) -> Bool {
        isValid(mac, info: "hatch-open-v1", fields: [origin, id], key: key)
    }

    /// `replySignature` of the extension: the reply fields of a decrypted
    /// push, which only then may be answered from the notification.
    public static func isValidReply(mac: String, origin: String, id: String, field: String, key: SymmetricKey) -> Bool {
        isValid(mac, info: "hatch-reply-tap-v1", fields: [origin, id, field], key: key)
    }

    private static func isValid(_ mac: String, info: String, fields: [String], key: SymmetricKey) -> Bool {
        guard let code = Data(base64Encoded: mac) else { return false }
        let derived = HKDF<SHA256>.deriveKey(inputKeyMaterial: key, info: Data(info.utf8), outputByteCount: 32)
        let message = ([info] + fields.flatMap { ["\($0.utf8.count)", $0] }).joined(separator: "|")
        return HMAC<SHA256>.isValidAuthenticationCode(code, authenticating: Data(message.utf8), using: derived)
    }

    /// Signs an answer sent from the notification:
    /// `hatch-response-v1|<timestamp>|<body>`.
    public static func response(timestamp: String, body: Data, key: SymmetricKey) -> String {
        let derived = HKDF<SHA256>.deriveKey(
            inputKeyMaterial: key, info: Data("hatch-response-v1".utf8), outputByteCount: 32)
        var message = Data("hatch-response-v1|\(timestamp)|".utf8)
        message.append(body)
        return Data(HMAC<SHA256>.authenticationCode(for: message, using: derived)).base64EncodedString()
    }
}

/// An answer to a notification's reply form, from the notification itself
/// (a tapped button or the system text reply), signed with this device's
/// push key: the app may only be woken in the background, without the
/// user's session (`POST /api/notifications/device-response`).
public struct PushReply: Equatable, Sendable {
    public static let categoryPrefix = "hatch.reply."
    public static let optionPrefix = "hatch.reply.option."
    public static let textAction = "hatch.reply.text"
    public static let formAction = "hatch.reply.form"

    public let origin: String
    public let request: HTTPRequest

    /// The `body` of the notification that says an answer was not taken.
    public static func failed(notificationId: String, origin: String) -> [String: Any] {
        ["hatchNotificationId": notificationId, "hatchOrigin": origin, "hatchAnswerFailed": true]
    }

    /// The request for `action` on the notification whose `body` and
    /// category are given; nil unless the extension signed the reply fields
    /// with the key `key(kid)`, so an unsigned reply never sends. `text` is
    /// the system text reply's.
    public static func make(
        action: String, text: String?, body: [String: Any]?, category: String, now: Date,
        key: (String) -> SymmetricKey?
    ) -> PushReply? {
        let isOption = action.hasPrefix(optionPrefix)
        guard isOption || action == textAction, let body,
            let origin = body["hatchOrigin"] as? String, let id = body["hatchNotificationId"] as? String,
            let field = body["hatchReplyField"] as? String, let kid = body["hatchKid"] as? String,
            let mac = body["hatchReplyMac"] as? String, category == categoryPrefix + id, let secret = key(kid),
            PushSignatures.isValidReply(mac: mac, origin: origin, id: id, field: field, key: secret),
            let base = URL(string: origin), ["https", "http"].contains(base.scheme?.lowercased() ?? "")
        else { return nil }
        let value = isOption ? String(action.dropFirst(optionPrefix.count)) : (text ?? "")
        var payload: [String: Any] = ["notificationId": id, "answers": [field: value]]
        // The revision the notification showed: the instance refuses the
        // answer if the sender asked again since.
        if let revision = (body["hatchRevision"] as? NSNumber)?.intValue { payload["revision"] = revision }
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]) else {
            return nil
        }
        let timestamp = String(Int64(now.timeIntervalSince1970 * 1000))
        let request = HTTPRequest(
            method: "POST", url: base.appendingPathComponent("api/notifications/device-response"),
            headers: [
                "content-type": "application/json", "x-hatch-kid": kid, "x-hatch-timestamp": timestamp,
                "x-hatch-signature": PushSignatures.response(timestamp: timestamp, body: data, key: secret),
            ], body: data, timeout: 20)
        return PushReply(origin: origin, request: request)
    }
}

/// How a Hatch notification shows while the app is in front: new ones and
/// alerting edits as banners; a silent edit only replaces the content in
/// the list; a recall shows nothing (the app also removes what it
/// recalls).
public enum PushPresentation: Equatable, Sendable {
    case banner, listOnly, nothing

    public static func of(_ body: [String: Any]?) -> PushPresentation {
        switch body?["hatchEvent"] as? String {
        case "recalled": return .nothing
        case "updated": return body?["hatchAlert"] as? Bool == true ? .banner : .listOnly
        default: return .banner
        }
    }
}
