import Foundation

/// The HTTP server an App has on this device (`docs/device-http.md`).
///
/// This file has what Hatch lets in, before an App sees anything of it, and
/// what it lets out of the App's answer: no network and no state, so that
/// every rule is a function of the request. The desktop core's `check.rs`
/// has the same rules, and `clients/phone-core/fixtures/device-http` the cases
/// that both follow.
public enum DeviceHttp {
    public static let capability = "device-http"

    /// The largest body of a request, and of an App's answer.
    static let maxBody = 1024 * 1024
    static let maxAnswer = 4 * 1024 * 1024
    /// The first line and the headers of a request, and how many headers.
    static let maxHead = 32 * 1024
    static let maxHeaders = 100
    /// The ports an App may wish for: those below are the system's.
    static let ports = 1024...65535

    /// The query parameter with the key. It is Hatch's, whoever may ask.
    static let key = "key"
    /// How long a browser that had the link gets in without it: a year.
    private static let cookieAge = 365 * 24 * 60 * 60

    /// Headers about one connection, which is Hatch's and not the App's.
    private static let hopByHop: Set<String> = [
        "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer",
        "transfer-encoding", "upgrade",
    ]

    /// Who may reach a server; the later one allows more.
    public enum Access: String, Comparable, Sendable {
        /// Who has the key.
        case link
        /// Everyone on the network.
        case open

        /// What the user consents to with it. Who opens a server to everyone
        /// may also give it a key.
        public var consent: [String: [String]] { ["access": self == .link ? ["link"] : ["link", "open"]] }

        public static func < (one: Access, other: Access) -> Bool { one == .link && other == .open }
    }

    /// An address of this device with a server's port.
    struct Address: Equatable, CustomStringConvertible {
        let ip: DeviceHttpIP
        let port: UInt16
        var description: String { "\(ip):\(port)" }
        var origin: String { "http://\(self)" }
    }

    /// The first line and the headers of a request. A header's name is in
    /// small letters; its value may be no text.
    struct Head: Equatable {
        let method: String
        let target: [UInt8]
        let headers: [Header]

        struct Header: Equatable {
            let name: String
            let value: [UInt8]
        }

        func all(_ name: String) -> [[UInt8]] { headers.filter { $0.name == name }.map(\.value) }

        /// The only value of header `name`; a refusal when it is there twice
        /// or is no text.
        fileprivate func one(_ name: String) throws -> String? {
            let values = all(name)
            guard let first = values.first else { return nil }
            guard values.count == 1, let text = DeviceHttp.text(first) else { throw Refused(status: 400) }
            return text
        }
    }

    /// Why a request goes no further.
    struct Refused: Error, Equatable { let status: Int }

    /// The request as the App hears of it, without its body.
    struct LetIn: Equatable {
        let method: String
        let path: String
        let query: String
        let headers: [String: String]
        /// The length of its body.
        let body: Int
    }

    enum Judged: Equatable {
        case letIn(LetIn)
        /// A browser that had the key in the address: it keeps the key in a
        /// cookie, and goes on at the address without it.
        case remember(location: String, cookie: String)
    }

    /// 128 random bits, as text that needs no escape in an address.
    static func newKey() -> String {
        var random = SystemRandomNumberGenerator()
        let bytes = (0..<16).map { _ in UInt8.random(in: .min ... .max, using: &random) }
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// Judges the request `head`, which came to the server's address `at`.
    static func judge(_ head: Head, at: Address, access: Access, key: String) throws -> Judged {
        // Only `GET /path`: neither a proxy's `GET http://…` nor a tunnel.
        guard head.method != "CONNECT", head.method != "TRACE", let (path, query) = split(head.target) else {
            throw Refused(status: 400)
        }
        // A name someone points at this device is not the device's: a page of
        // theirs would read the answers as its own (DNS rebinding).
        guard let host = try head.one("host") else { throw Refused(status: 400) }
        guard host == at.description else { throw Refused(status: 421) }
        guard head.all("origin").allSatisfy({ $0 == Array(at.origin.utf8) }) else { throw Refused(status: 403) }

        var inQuery = false
        var others: [ArraySlice<UInt8>] = []
        for pair in query.split(separator: UInt8(ascii: "&")) {
            let parts = pair.split(separator: UInt8(ascii: "="), maxSplits: 1, omittingEmptySubsequences: false)
            if !parts[0].elementsEqual(Self.key.utf8) {
                others.append(pair)
            } else if parts.count == 2, isKey(parts[1], key) {
                inQuery = true
            }
        }
        let cookie = "\(cookies)\(at.port)="
        if access == .link {
            let inCookie = head.all("cookie").contains { line in
                line.split(separator: UInt8(ascii: ";")).contains { part in
                    let part = trimmed(part)
                    return part.starts(with: cookie.utf8) && isKey(part.dropFirst(cookie.utf8.count), key)
                }
            }
            guard inQuery || inCookie || head.all("authorization").contains(where: { isBearer($0, key) }) else {
                throw Refused(status: 401)
            }
        }
        let rest = String(decoding: Array(others.joined(separator: "&".utf8)), as: UTF8.self)
        if access == .link, inQuery, head.method == "GET", showsPages(head) {
            // Whole: a path that begins with `//` would name another host.
            let location = "\(at.origin)\(path)\(rest.isEmpty ? "" : "?\(rest)")"
            return .remember(
                location: location,
                cookie: "\(cookie)\(key); Path=/; Max-Age=\(cookieAge); HttpOnly; SameSite=Lax")
        }
        // Two rules for the end of a body are one too many: only a length.
        guard head.all("transfer-encoding").isEmpty else { throw Refused(status: 411) }
        var body = 0
        if let length = try head.one("content-length") {
            guard !length.isEmpty, length.utf8.allSatisfy({ (UInt8(ascii: "0")...UInt8(ascii: "9")).contains($0) }),
                let length = UInt64(length)
            else { throw Refused(status: 400) }
            guard length <= UInt64(maxBody) else { throw Refused(status: 413) }
            body = Int(length)
        }
        return .letIn(
            LetIn(method: head.method, path: path, query: rest, headers: heard(head, key), body: body))
    }

    /// What the name of the cookie with a server's key starts with; its port
    /// follows: cookies go to every port of a host.
    private static let cookies = "hatch-"

    /// The path and the query of a request's target, which begins with `/`;
    /// nil for one that names another host, or has what no address has.
    private static func split(_ target: [UInt8]) -> (path: String, query: ArraySlice<UInt8>)? {
        let target = target.prefix { $0 != UInt8(ascii: "#") }
        let path = target.prefix { $0 != UInt8(ascii: "?") }
        let query = target.dropFirst(path.count + 1)
        func isMade(_ part: ArraySlice<UInt8>, without: String) -> Bool {
            part.allSatisfy { (0x21..<0x7F).contains($0) && !without.utf8.contains($0) }
        }
        guard path.first == UInt8(ascii: "/"), isMade(path, without: "<>`"), isMade(query, without: "<>\"")
        else { return nil }
        return (String(decoding: path, as: UTF8.self), query)
    }

    /// Compared in a time that says nothing of where they differ.
    private static func isKey(_ given: some Sequence<UInt8>, _ key: String) -> Bool {
        let given = Array(given)
        let key = Array(key.utf8)
        return given.count == key.count && timingsafe_bcmp(given, key, key.count) == 0
    }

    private static func isBearer(_ value: [UInt8], _ key: String) -> Bool {
        guard let space = value.firstIndex(of: UInt8(ascii: " ")) else { return false }
        return String(decoding: value[..<space], as: UTF8.self).lowercased() == "bearer"
            && isKey(trimmed(value[space...]), key)
    }

    private static func isSpace(_ byte: UInt8) -> Bool { byte == UInt8(ascii: " ") || byte == UInt8(ascii: "\t") }

    private static func trimmed(_ bytes: ArraySlice<UInt8>) -> ArraySlice<UInt8> {
        var bytes = bytes.drop(while: isSpace)
        while let last = bytes.last, isSpace(last) { bytes.removeLast() }
        return bytes
    }

    /// A header's value where it is plain ASCII.
    private static func text(_ value: [UInt8]) -> String? {
        value.allSatisfy { (0x20..<0x7F).contains($0) || $0 == 0x09 } ? String(decoding: value, as: UTF8.self) : nil
    }

    /// A browser that opens an address asks for a page; one that loads a
    /// picture or runs a script does not, nor does a command line tool.
    private static func showsPages(_ head: Head) -> Bool {
        head.all("accept").first.flatMap(text)?.contains("text/html") ?? false
    }

    /// The headers the App hears: by name in small letters, without those of
    /// the connection and without what let the sender in. No cookies: a
    /// browser sends those of every server on this device.
    private static func heard(_ head: Head, _ key: String) -> [String: String] {
        var found: [String: [String]] = [:]
        for header in head.headers where !hopByHop.contains(header.name) && header.name != "cookie" {
            if header.name == "authorization", isBearer(header.value, key) { continue }
            if header.name == "referer", Data(header.value).range(of: Data(key.utf8)) != nil { continue }
            found[header.name, default: []].append(String(decoding: header.value, as: UTF8.self))
        }
        return found.mapValues { $0.joined(separator: ", ") }
    }

    // MARK: - Answers

    /// The App's answer to a request, checked.
    struct Answer: Equatable {
        let status: Int
        /// Names in small letters.
        var headers: [(name: String, value: String)]
        let body: Data

        static func == (one: Answer, other: Answer) -> Bool {
            one.status == other.status && one.body == other.body
                && one.headers.elementsEqual(other.headers) { $0 == $1 }
        }
    }

    /// What is wrong with a call's arguments, for the App's log.
    struct Invalid: Error, Equatable { let message: String }

    /// Reads `respond`'s arguments.
    static func answer(_ input: [String: Any]) throws -> Answer {
        guard let status = integer(input["status"]), (200...599).contains(status) else {
            throw Invalid(message: "The status of an answer is a number from 200 to 599.")
        }
        let headers: [String: Any]
        switch given(input, "headers") {
        case nil: headers = [:]
        case let some as [String: Any]: headers = some
        default: throw Invalid(message: "The headers of an answer are an object.")
        }
        let told = try told(headers)
        let text: String
        switch given(input, "body") {
        case nil: text = ""
        case let some as String: text = some
        default: throw Invalid(message: "The body of an answer is a text.")
        }
        let body: Data
        switch given(input, "encoding") as? String {
        case nil, "utf8": body = Data(text.utf8)
        case "base64":
            guard let bytes = Data(base64Encoded: text) else {
                throw Invalid(message: "The body of the answer is no base64.")
            }
            body = bytes
        default: throw Invalid(message: "A body is encoded as utf8 or base64.")
        }
        guard body.count <= maxAnswer else {
            throw Invalid(message: "An answer is at most \(maxAnswer / 1024 / 1024) MiB.")
        }
        return Answer(status: status, headers: told, body: body)
    }

    /// The headers of the App's answer that Hatch passes on, and its own.
    private static func told(_ given: [String: Any]) throws -> [(name: String, value: String)] {
        var headers: [(name: String, value: String)] = []
        for (name, value) in given {
            let wrong = Invalid(message: "\"\(name)\" is no header with text or a list of texts.")
            guard !name.isEmpty, name.utf8.allSatisfy(isNameByte) else { throw wrong }
            let known = name.lowercased()
            for value in value as? [Any] ?? [value] {
                guard let text = value as? String, text.utf8.allSatisfy({ $0 >= 0x20 && $0 != 0x7F || $0 == 0x09 })
                else { throw wrong }
                if !isHatchs(known) { headers.append((known, text)) }
            }
        }
        // Pages here have the server's address and no more: the App's pages
        // may need it, other sites do not. (`no-referrer` would send their
        // forms with `Origin: null`, which is refused.)
        headers.removeAll { $0.name == "referrer-policy" }
        headers.append(("referrer-policy", "same-origin"))
        // Else a page elsewhere could lay itself over the App's, and have the
        // user press what they do not see. A browser goes by the policy alone
        // where that says who may.
        let policies = headers.filter { $0.name == "content-security-policy" }
        if !policies.contains(where: { namesFrames($0.value) }), !headers.contains(where: { $0.name == "x-frame-options" })
        {
            headers.append(("x-frame-options", "SAMEORIGIN"))
        }
        return headers
    }

    /// Whether a policy, or one of several, says who may show the page in a
    /// frame.
    private static func namesFrames(_ policies: String) -> Bool {
        policies.utf8.split(whereSeparator: { ",;".utf8.contains($0) }).contains { directive in
            let name = directive.split(whereSeparator: isSpace).first
            return name.map { String(decoding: $0, as: UTF8.self).lowercased() } == "frame-ancestors"
        }
    }

    /// Whether the header is one that only Hatch sets, or nobody. A cookie
    /// would go to every server on this device.
    private static func isHatchs(_ name: String) -> Bool {
        hopByHop.contains(name) || name == "content-length" || name.hasPrefix("access-control-") || name == "set-cookie"
    }

    /// What a header's name consists of (RFC 9110, `tchar`).
    private static func isNameByte(_ byte: UInt8) -> Bool {
        switch byte {
        case UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "A")...UInt8(ascii: "Z"),
            UInt8(ascii: "0")...UInt8(ascii: "9"):
            return true
        default: return "!#$%&'*+-.^_`|~".utf8.contains(byte)
        }
    }

    // MARK: - Calls

    /// What an App starts its server with.
    struct Wish: Equatable {
        var access = Access.link
        var port: UInt16?
    }

    /// Reads `start`'s arguments. `background` changes nothing here: iOS runs
    /// no App that is not on screen.
    static func wish(_ input: [String: Any]) throws -> Wish {
        var wish = Wish()
        if let access = given(input, "access") {
            guard let access = (access as? String).flatMap(Access.init) else {
                throw Invalid(message: "The access of a server is link or open.")
            }
            wish.access = access
        }
        if let background = given(input, "background"), !isBool(background) {
            throw Invalid(message: "background is true or false.")
        }
        if let port = given(input, "port") {
            guard let port = integer(port), ports.contains(port) else {
                throw Invalid(message: "The port of a server is a number from 1024 to 65535.")
            }
            wish.port = UInt16(port)
        }
        return wish
    }

    private static func given(_ input: [String: Any], _ name: String) -> Any? {
        input[name].flatMap { $0 is NSNull ? nil : $0 }
    }

    private static func isBool(_ value: Any) -> Bool {
        (value as? NSNumber).map { CFGetTypeID($0) == CFBooleanGetTypeID() } ?? false
    }

    private static func integer(_ value: Any?) -> Int? {
        guard let value, !isBool(value), let number = value as? NSNumber else { return nil }
        return Int(exactly: number.doubleValue)
    }
}
