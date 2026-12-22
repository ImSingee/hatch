import CryptoKit
import Foundation
import HatchAppCore

/// The central server this build asks for announcements
/// (`docs/central-server-protocol.md`): its URL and the public keys its
/// answers are signed with, both compiled in. None: the app asks nobody and
/// lists no `announcements` capability.
public struct CentralServer: Sendable {
    /// `https://host[:port][/path]`, without a trailing slash.
    public let url: String
    /// The public keys, by the id a signature names.
    let keys: [String: Curve25519.Signing.PublicKey]

    /// Nil for an empty or unusable URL, and without a key: there is nothing
    /// to ask or nothing to believe. `keys` are base64, 32 bytes each.
    public init?(url: String, keys: [String], allowLoopbackHTTP: Bool) {
        var text = url.trimmingCharacters(in: .whitespacesAndNewlines)
        while text.hasSuffix("/") { text.removeLast() }
        guard !text.isEmpty, let parts = URLComponents(string: text), let host = parts.host, !host.isEmpty,
            parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil
        else { return nil }
        let loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].contains(host.lowercased())
        guard parts.scheme == "https" || (parts.scheme == "http" && loopback && allowLoopbackHTTP) else { return nil }
        var known: [String: Curve25519.Signing.PublicKey] = [:]
        for key in keys {
            guard let raw = Data(base64Encoded: key), raw.count == 32,
                let publicKey = try? Curve25519.Signing.PublicKey(rawRepresentation: raw)
            else { continue }
            known[Self.keyID(raw)] = publicKey
        }
        guard !known.isEmpty else { return nil }
        self.url = text
        self.keys = known
    }

    /// The first 8 bytes of the key's SHA-256, in hexadecimal.
    static func keyID(_ raw: Data) -> String {
        SHA256.hash(data: raw).prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    /// Where `client` asks, with everything it tells the server.
    public func announcementsAddress(_ client: AnnouncementClient) -> String {
        let query = [
            ("client", client.name), ("version", client.version), ("build", client.build),
            ("channel", client.channel), ("os_version", client.osVersion),
        ].map { name, value in "\(name)=\(Self.parameter(value))" }
        return "\(url)/v1/announcements?\(query.joined(separator: "&"))"
    }

    /// At most 64 characters of `A-Z a-z 0-9 . + - _`; any other is `_`.
    private static func parameter(_ value: String) -> String {
        value.unicodeScalars.prefix(64).map { scalar in
            switch scalar {
            case "a"..."z", "A"..."Z", "0"..."9", ".", "-", "_": return String(scalar)
            case "+": return "%2B"
            default: return "_"
            }
        }.joined()
    }
}

/// What the app tells the central server about itself, and nothing else.
public struct AnnouncementClient: Equatable, Sendable {
    public var name: String
    public var version: String
    public var build: String
    public var channel: String
    public var osVersion: String

    public init(name: String, version: String, build: String, channel: String, osVersion: String) {
        self.name = name
        self.version = version
        self.build = build
        self.channel = channel
        self.osVersion = osVersion
    }
}

public struct Announcement: Equatable, Sendable {
    public struct Action: Equatable, Sendable {
        public var label: [String: String]
        public var url: String
    }

    public var id: String
    public var critical: Bool
    public var title: [String: String]
    /// Markdown.
    public var body: [String: String]
    public var actions: [Action]
    /// Milliseconds since the epoch: it shows from `startsAt` until just
    /// before `endsAt`.
    public var startsAt: Int64
    public var endsAt: Int64

    /// Its entry in `hatch.host.announcements.changed`.
    var entry: [String: Any] {
        [
            "id": id, "severity": critical ? "critical" : "important", "title": title, "body": body,
            "actions": actions.map { ["label": $0.label, "url": $0.url] as [String: Any] },
        ]
    }
}

/// An answer of the central server that passed every check.
public struct AnnouncementPayload: Equatable, Sendable {
    public var issuedAt: Int64
    public var expiresAt: Int64
    public var pollAfter: Int64
    public var announcements: [Announcement]

    /// The most announcements a client shows.
    static let maxShown = 8

    /// The announcements to show at `now`, in the server's order.
    public func shown(at now: Int64) -> [Announcement] {
        guard now < expiresAt else { return [] }
        let current = announcements.filter { $0.startsAt <= now && now < $0.endsAt }
        return Array((current.filter(\.critical) + current.filter { !$0.critical }).prefix(Self.maxShown))
    }

    /// When `shown` next changes on its own.
    func nextChange(after now: Int64) -> Int64? {
        ([expiresAt] + announcements.flatMap { [$0.startsAt, $0.endsAt] }).filter { $0 > now }.min()
    }

    /// Why an answer is refused, in the order the checks run
    /// (`docs/central-server-protocol.md`, "Checks").
    public enum Refusal: String, Error {
        case tooLarge = "too_large"
        case malformed
        case unknownKey = "unknown_key"
        case badSignature = "bad_signature"
        case invalid
        case wrongClient = "wrong_client"
        case fromFuture = "from_future"
        case expired
        case older
    }

    /// The largest answer, in bytes.
    public static let maxBody = 262_144
    /// How far ahead of this device's clock an answer may be issued.
    static let maxAhead: Int64 = 86_400_000
    /// What a signature covers in front of the payload.
    private static let context = Data("hatch.announcements.v1\n".utf8)

    /// Reads an answer for `client` at `now`. `newest` is the newest
    /// `issued_at` accepted from this server before.
    public static func read(
        _ body: Data, client: String, server: CentralServer, now: Int64, newest: Int64?
    ) throws -> AnnouncementPayload {
        guard body.count <= maxBody else { throw Refusal.tooLarge }
        let (bytes, signatures) = try envelope(body)
        let known = signatures.compactMap { signature in server.keys[signature.key].map { ($0, signature.sig) } }
        guard !known.isEmpty else { throw Refusal.unknownKey }
        let covered = context + bytes
        guard known.contains(where: { key, sig in key.isValidSignature(sig, for: covered) }) else {
            throw Refusal.badSignature
        }
        guard let json = try? StrictJSON.read(bytes), json["v"]?.whole == 1, let named = json["client"]?.text,
            let issuedAt = json["issued_at"]?.whole, let expiresAt = json["expires_at"]?.whole,
            let pollAfter = json["poll_after_s"]?.whole, case .array(let entries)? = json["announcements"]
        else { throw Refusal.invalid }
        guard named == client else { throw Refusal.wrongClient }
        guard issuedAt <= now + maxAhead else { throw Refusal.fromFuture }
        guard now < expiresAt else { throw Refusal.expired }
        guard issuedAt >= newest ?? 0 else { throw Refusal.older }
        // One that breaks a rule is left out: the payload is signed, so it
        // is the server's mistake, and the others still matter.
        var ids = Set<String>()
        let announcements = entries.compactMap(Announcement.init(reading:)).filter { ids.insert($0.id).inserted }
        return AnnouncementPayload(
            issuedAt: issuedAt, expiresAt: expiresAt, pollAfter: min(max(pollAfter, 60), 86_400),
            announcements: announcements)
    }

    private static func envelope(_ body: Data) throws -> (Data, [(key: String, sig: Data)]) {
        guard let json = try? StrictJSON.read(body), let payload = json["payload"]?.base64,
            case .array(let list)? = json["signatures"], (1...8).contains(list.count)
        else { throw Refusal.malformed }
        let signatures = try list.map { entry -> (key: String, sig: Data) in
            guard let key = entry["key"]?.text, key.utf8.count == 16,
                key.utf8.allSatisfy({ (0x30...0x39).contains($0) || (0x61...0x66).contains($0) }),
                let sig = entry["sig"]?.base64, sig.count == 64
            else { throw Refusal.malformed }
            return (key, sig)
        }
        return (payload, signatures)
    }
}

extension Announcement {
    fileprivate init?(reading json: StrictJSON) {
        guard let id = json["id"]?.text, (1...100).contains(id.utf8.count),
            id.utf8.allSatisfy({ Self.isAlphanumeric($0) || [0x2d, 0x2e, 0x5f].contains($0) }),
            let severity = json["severity"]?.text,
            let title = Self.words(json["title"], max: 400, oneLine: true),
            let body = Self.words(json["body"], max: 16_384, oneLine: false),
            let startsAt = json["starts_at"]?.whole, let endsAt = json["ends_at"]?.whole
        else { return nil }
        var actions: [Action] = []
        switch json["actions"] {
        case nil: break
        case .array(let entries)?:
            for entry in entries {
                guard let label = Self.words(entry["label"], max: 120, oneLine: true), let url = entry["url"]?.text,
                    Self.isWebLink(url)
                else { continue }
                actions.append(Action(label: label, url: url))
            }
        default: return nil
        }
        self.init(
            id: id, critical: severity == "critical", title: title, body: body, actions: Array(actions.prefix(3)),
            startsAt: startsAt, endsAt: endsAt)
    }

    private static func isAlphanumeric(_ byte: UInt8) -> Bool {
        (0x30...0x39).contains(byte) || (0x41...0x5a).contains(byte) || (0x61...0x7a).contains(byte)
    }

    /// Text by language tag, always with `en`.
    private static func words(_ json: StrictJSON?, max: Int, oneLine: Bool) -> [String: String]? {
        guard let members = json?.members, (1...16).contains(members.count) else { return nil }
        var out: [String: String] = [:]
        for member in members {
            guard isLanguageTag(member.key), let text = member.value.text, (1...max).contains(text.utf8.count),
                !oneLine || !text.unicodeScalars.contains(where: { $0.properties.generalCategory == .control })
            else { return nil }
            out[member.key] = text
        }
        return out["en"] == nil ? nil : out
    }

    /// `en`, `zh-CN`: letters, then parts of letters and digits.
    private static func isLanguageTag(_ tag: String) -> Bool {
        let parts = tag.utf8.split(separator: 0x2d, omittingEmptySubsequences: false)
        guard let first = parts.first, (2...8).contains(first.count), first.allSatisfy({ $0 >= 0x41 }) else {
            return false
        }
        return parts.allSatisfy { (1...8).contains($0.count) && $0.allSatisfy(isAlphanumeric) }
    }

    /// Whether an action may open `url`: a web page and nothing else, in
    /// printable ASCII, without a user name in front of the host.
    static func isWebLink(_ url: String) -> Bool {
        let bytes = Array(url.utf8)
        guard bytes.count <= 2048, bytes.allSatisfy({ (0x21...0x7e).contains($0) && $0 != UInt8(ascii: "\\") }),
            let scheme = ["https://", "http://"].first(where: { url.lowercased().hasPrefix($0) })
        else { return false }
        let host = bytes.dropFirst(scheme.utf8.count).prefix { !Array("/?#".utf8).contains($0) }
        return !host.isEmpty && !host.contains(UInt8(ascii: "@"))
    }
}

extension StrictJSON {
    fileprivate var text: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    /// A number written as 1 to 15 digits.
    fileprivate var whole: Int64? {
        guard case .number(let written) = self, written.utf8.count <= 15,
            written.utf8.allSatisfy({ (0x30...0x39).contains($0) })
        else { return nil }
        return Int64(written)
    }

    /// Standard base64 with padding (`Data` takes no other).
    fileprivate var base64: Data? { text.flatMap { Data(base64Encoded: $0) } }
}
