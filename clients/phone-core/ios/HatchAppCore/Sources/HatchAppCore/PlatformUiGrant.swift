import Foundation

/// What a capability declaration or grant allows, as NSH 0.11.0 reads it:
/// check 5 of `docs/platform-ui-host.md` ("How check 5 reads
/// capabilities" lists every leaf). `scripts/grant.ts` and the Kotlin core
/// read the same way; `packages/hatch-platform-ui/grant-vectors.json` holds
/// the vectors all three run, which `packages/hatch-nshpkg` checks against
/// NSH itself. A declaration NSH would not read whole (an unknown
/// capability or key, a value of another type or one NSH refuses) is
/// refused, though NSH would drop some of what it cannot read: the check
/// does not depend on the runtime.
public struct PlatformUiGrant: Sendable {
    /// Where a declaration cannot be read.
    public struct Refused: Error, Equatable {
        public let path: String
    }

    /// The keys NSH 0.11.0 reads in each object of `capabilities`, in its order.
    public static let keys: [String: [String]] = [
        "capabilities": [
            "windows", "network", "webview", "statusBar", "clipboard", "picker", "share", "speech",
            "notifications", "audio", "mediaSession", "mediaLibrary", "application", "homeDir", "openUrl", "process", "fs", "host",
        ],
        "network": ["hosts", "http", "sockets"],
        "network.http[]": [
            "host", "methods", "scheme", "schemes", "port", "paths", "pathPrefix", "pathPrefixes", "path_prefixes",
        ],
        "webview": ["hosts", "input", "media", "runtimeOrigin"],
        "openUrl": ["schemes"],
        "process": ["execute", "exit", "env"],
        "fs": ["read", "write"],
        "windows": ["kinds", "levels", "max", "overlay"],
    ]

    static let flags = [
        "statusBar", "clipboard", "picker", "share", "speech", "notifications", "audio", "mediaSession", "mediaLibrary",
        "application", "homeDir",
    ]

    /// Every one of a list (`nil`), or the names listed.
    typealias Some = [String]?

    struct Windows: Sendable {
        var kinds: Some
        var levels: Some
        var max: UInt32?
        var overlay: Bool
    }

    struct WebView: Sendable {
        var hosts: [String]
        var input: Bool
        var media: [String]
        var runtimeOrigin: Bool
    }

    var windows: Windows?
    var hosts: [String]
    /// Each `network.http` entry: its host, and its whole as written.
    var http: [(host: String, key: String)]
    var sockets: [String]
    var webview: WebView?
    var flags: Set<String>
    /// Absent: none; `.some(nil)`: every scheme.
    var openUrl: Some?
    var execute: [String]
    var exit: Bool
    var env: [String]
    var read: [String]
    var write: [String]
    var host: [String]

    /// The host's grant: the JSON of its built-in copy's `nsh.json`
    /// `capabilities`. Nil when it is not plain JSON or NSH 0.11.0 would not
    /// read it whole.
    public init?(json: Data) {
        guard let value = try? StrictJSON.read(json), let grant = try? PlatformUiGrant(reading: value) else {
            return nil
        }
        self = grant
    }

    public init(reading value: StrictJSON) throws {
        let caps = try Self.section(value, "", Self.keys["capabilities"]!)

        if case .bool(true) = caps["windows"] {
            windows = Windows(kinds: nil, levels: nil, max: nil, overlay: false)
        } else if let w = caps["windows"], !Self.isFalse(w) {
            let s = try Self.section(w, "windows", Self.keys["windows"]!)
            var max: UInt32?
            if let m = s["max"] {
                guard case .number(let text) = m, text.unicodeScalars.allSatisfy({ ("0"..."9").contains($0) }),
                    text == "0" || !text.hasPrefix("0"), let n = UInt32(text)
                else { throw Refused(path: "windows.max") }
                max = n
            }
            windows = Windows(
                kinds: try Self.someOrAll(s["kinds"], "windows.kinds", Self.oneOf(Self.windowKinds)),
                levels: try Self.someOrAll(s["levels"], "windows.levels", Self.oneOf(Self.windowLevels)), max: max,
                overlay: try Self.flag(s["overlay"], "windows.overlay"))
        }

        let n = try caps["network"].map { try Self.section($0, "network", Self.keys["network"]!) } ?? .object([])
        hosts = try Self.names(n["hosts"], "network.hosts", Self.hostPattern)
        var http: [(host: String, key: String)] = []
        if let list = n["http"] {
            guard case .array(let entries) = list else { throw Refused(path: "network.http") }
            let known = Self.keys["network.http[]"]!
            for entry in entries {
                // An entry is refused whole, at the list: NSH drops it whole.
                guard let members = entry.members,
                    members.allSatisfy({ m in known.contains { Self.same($0, m.key) } }),
                    Self.httpEntry(entry), case .string(let host) = entry["host"]
                else { throw Refused(path: "network.http") }
                http.append((host, Self.canonical(entry)))
            }
        }
        self.http = http
        sockets = try Self.names(n["sockets"], "network.sockets", Self.socket)

        if let w = caps["webview"] {
            let s = try Self.section(w, "webview", Self.keys["webview"]!)
            webview = WebView(
                hosts: try Self.names(s["hosts"], "webview.hosts", Self.hostPattern),
                input: try Self.flag(s["input"], "webview.input"),
                media: try Self.names(s["media"], "webview.media", Self.oneOf(Self.webMedia)),
                runtimeOrigin: try Self.flag(s["runtimeOrigin"], "webview.runtimeOrigin"))
        }

        flags = []
        for key in Self.flags {
            if try Self.flag(caps[key], key) { flags.insert(key) }
        }

        if case .bool(true) = caps["openUrl"] {
            openUrl = .some(nil)
        } else if let o = caps["openUrl"], !Self.isFalse(o) {
            let s = try Self.section(o, "openUrl", Self.keys["openUrl"]!)
            openUrl = .some(try Self.someOrAll(s["schemes"], "openUrl.schemes", Self.urlScheme)?.map(Self.asciiLower))
        }

        let p = try caps["process"].map { try Self.section($0, "process", Self.keys["process"]!) } ?? .object([])
        let f = try caps["fs"].map { try Self.section($0, "fs", Self.keys["fs"]!) } ?? .object([])
        execute = try Self.names(p["execute"], "process.execute", Self.command)
        exit = try Self.flag(p["exit"], "process.exit")
        env = try Self.names(p["env"], "process.env", Self.envName)
        read = try Self.names(f["read"], "fs.read", Self.pathPattern)
        write = try Self.names(f["write"], "fs.write", Self.pathPattern)

        switch caps["host"] {
        case .bool(true): host = ["*"]
        case .bool(false): host = []
        case let h: host = try Self.names(h, "host", Self.hostFunction)
        }
    }

    /// The first path where `self` allows what `grant` does not, in NSH's order.
    func excess(over grant: PlatformUiGrant) -> String? {
        if let d = windows {
            guard let g = grant.windows else { return "windows" }
            if !Self.some(d.kinds, within: g.kinds) { return "windows.kinds" }
            if !Self.levels(d.levels, within: g.levels) { return "windows.levels" }
            if let gmax = g.max, d.max.map({ $0 > gmax }) ?? true { return "windows.max" }
            if d.overlay && !g.overlay { return "windows.overlay" }
        }
        if !Self.hosts(hosts, within: grant.hosts) { return "network.hosts" }
        let httpCovered = http.allSatisfy { entry in
            Self.hosts([entry.host], within: grant.hosts) || grant.http.contains { Self.same($0.key, entry.key) }
        }
        if !httpCovered { return "network.http" }
        if !Self.listed(sockets, within: grant.sockets) { return "network.sockets" }
        if let d = webview {
            guard let g = grant.webview else { return "webview" }
            if !Self.hosts(d.hosts, within: g.hosts) { return "webview.hosts" }
            if d.input && !g.input { return "webview.input" }
            if !Self.listed(d.media, within: g.media) { return "webview.media" }
            if d.runtimeOrigin && !g.runtimeOrigin { return "webview.runtimeOrigin" }
        }
        for key in Self.flags where flags.contains(key) && !grant.flags.contains(key) { return key }
        if let d = openUrl {
            guard let g = grant.openUrl else { return "openUrl" }
            if !Self.some(d, within: g) { return "openUrl.schemes" }
        }
        if !Self.listed(execute, within: grant.execute) { return "process.execute" }
        if exit && !grant.exit { return "process.exit" }
        if !Self.listed(env, within: grant.env) { return "process.env" }
        if !Self.listed(read, within: grant.read) { return "fs.read" }
        if !Self.listed(write, within: grant.write) { return "fs.write" }
        if !Self.hostFunctions(host, within: grant.host) { return "host" }
        return nil
    }

    // MARK: Reading

    /// An object of `keys` at `path` (`""`: `capabilities` itself): no
    /// object is refused at `path`, another key at its own.
    static func section(_ value: StrictJSON, _ path: String, _ keys: [String]) throws -> StrictJSON {
        guard let members = value.members else { throw Refused(path: path.isEmpty ? "capabilities" : path) }
        let unknown = members.map(\.key).filter { key in !keys.contains { same($0, key) } }
            .sorted { Array($0.utf16).lexicographicallyPrecedes(Array($1.utf16)) }
        if let key = unknown.first { throw Refused(path: path.isEmpty ? key : "\(path).\(key)") }
        return value
    }

    static func isFalse(_ value: StrictJSON) -> Bool {
        if case .bool(false) = value { return true }
        return false
    }

    static func flag(_ value: StrictJSON?, _ path: String) throws -> Bool {
        guard let value else { return false }
        guard case .bool(let b) = value else { throw Refused(path: path) }
        return b
    }

    /// A list of strings, each one `valid` accepts.
    static func names(_ value: StrictJSON?, _ path: String, _ valid: (String) -> Bool) throws -> [String] {
        guard let value else { return [] }
        guard case .array(let items) = value else { throw Refused(path: path) }
        return try items.map {
            guard case .string(let s) = $0, valid(s) else { throw Refused(path: path) }
            return s
        }
    }

    /// A list where none listed means every one (nil).
    static func someOrAll(_ value: StrictJSON?, _ path: String, _ valid: (String) -> Bool) throws -> Some {
        let list = try names(value, path, valid)
        return list.isEmpty ? nil : list
    }

    static func asciiLower(_ text: String) -> String {
        var out = String.UnicodeScalarView()
        for c in text.unicodeScalars {
            out.append(("A"..."Z").contains(c) ? Unicode.Scalar(c.value + 32)! : c)
        }
        return String(out)
    }

    /// One spelling of `value`: equal only for the same JSON written alike.
    static func canonical(_ value: StrictJSON) -> String {
        func quoted(_ s: String) -> String {
            "\"" + s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") + "\""
        }
        switch value {
        case .null: return "null"
        case .bool(let b): return b ? "true" : "false"
        case .number(let n): return n
        case .string(let s): return quoted(s)
        case .array(let items): return "[" + items.map(canonical).joined(separator: ",") + "]"
        case .object(let members):
            let sorted = members.sorted { Array($0.key.utf16).lexicographicallyPrecedes(Array($1.key.utf16)) }
            return "{" + sorted.map { quoted($0.key) + ":" + canonical($0.value) }.joined(separator: ",") + "}"
        }
    }

    // MARK: Values
    //
    // What NSH 0.11.0's strict parse accepts in each leaf (`access.rs`), read
    // as on a Unix-like host. The values are compared as written, so a value
    // NSH would rewrite (` Example.com `, `get`) is covered only by the same
    // spelling.

    typealias Scalars = [Unicode.Scalar]

    static let windowKinds = ["normal", "dialog", "panel", "popup", "overlay"]
    static let windowLevels = ["normal", "floating", "aboveDock", "desktopIcon", "screenSaver"]
    static let webMedia = ["microphone", "camera"]
    static let httpSchemes = ["http", "https", "ws", "wss"]
    static let homePrefixes = ["$HOME", "${HOME}", "$USERPROFILE", "${USERPROFILE}", "%USERPROFILE%", "~"]
    static let placeholders = ["${dataDir}", "${pluginDir}", "${homeDir}", "${cacheDir}"]

    static func oneOf(_ allowed: [String]) -> (String) -> Bool {
        { name in allowed.contains { same($0, name) } }
    }

    static func alphanumeric(_ c: Unicode.Scalar) -> Bool {
        ("a"..."z").contains(c) || ("A"..."Z").contains(c) || ("0"..."9").contains(c)
    }

    static func any(_ c: Unicode.Scalar, of set: String) -> Bool {
        set.unicodeScalars.contains(c)
    }

    static func lower(_ text: Scalars) -> Scalars {
        text.map { ("A"..."Z").contains($0) ? Unicode.Scalar($0.value + 32)! : $0 }
    }

    /// Rust's `str::trim`: Unicode `White_Space` at either end.
    static func rustTrim(_ text: String) -> Scalars {
        func space(_ c: Unicode.Scalar) -> Bool {
            switch c.value {
            case 0x9...0xD, 0x20, 0x85, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000:
                return true
            default: return false
            }
        }
        var s = Scalars(text.unicodeScalars)
        while let c = s.first, space(c) { s.removeFirst() }
        while let c = s.last, space(c) { s.removeLast() }
        return s
    }

    /// The scalars after `prefix`, when `text` starts with it.
    static func tail(_ text: Scalars, after prefix: String) -> Scalars? {
        let p = Scalars(prefix.unicodeScalars)
        return text.starts(with: p) ? Scalars(text.dropFirst(p.count)) : nil
    }

    static func has(_ text: Scalars, _ part: String) -> Bool {
        let p = Scalars(part.unicodeScalars)
        guard p.count <= text.count else { return false }
        return (0...(text.count - p.count)).contains { Scalars(text[$0..<($0 + p.count)]) == p }
    }

    /// `HostPattern::new`: `*`, or a host of `[a-z0-9.:[]-]`, after `*.`.
    static func hostPattern(_ pattern: String) -> Bool {
        let p = lower(rustTrim(pattern))
        if p == ["*"] { return true }
        let host = tail(p, after: "*.") ?? p
        return !host.isEmpty && host.allSatisfy { alphanumeric($0) || any($0, of: ".:[]-") }
    }

    /// `SocketGrant::new`: an exact `host:port`, `[v6]:port` for IPv6.
    static func socket(_ grant: String) -> Bool {
        let text = rustTrim(grant)
        guard let colon = text.lastIndex(of: ":") else { return false }
        var port = text[(colon + 1)...]
        if port.first == "+" { port = port.dropFirst() }
        guard !port.isEmpty, port.allSatisfy({ ("0"..."9").contains($0) }) else { return false }
        let digits = port.drop { $0 == "0" }
        guard digits.count <= 5, let n = Int(String(String.UnicodeScalarView(digits))), (1...65535).contains(n)
        else { return false }
        let host = lower(Scalars(text[..<colon]))
        if host.count >= 2, host.first == "[", host.last == "]" {
            let v6 = host.dropFirst().dropLast()
            return !v6.isEmpty && v6.allSatisfy { ("0"..."9").contains($0) || ("a"..."f").contains($0) || any($0, of: ":.") }
        }
        return !host.isEmpty && host.allSatisfy { alphanumeric($0) || any($0, of: ".-") }
    }

    /// `valid_command`: an exact executable name, a rooted path or a bundled program (`asset:/…`).
    static func command(_ name: String) -> Bool {
        let s = Scalars(name.unicodeScalars)
        guard !s.isEmpty, !s.contains(where: { any($0, of: "\0*") }) else { return false }
        if s.first == "/" || s.starts(with: "asset:/".unicodeScalars) { return true }
        return !s.contains(where: { any($0, of: "/\\:") }) && s != ["."] && s != [".", "."]
    }

    /// `process.env`: a nonempty name without `=`.
    static func envName(_ name: String) -> Bool {
        !name.unicodeScalars.isEmpty && !name.unicodeScalars.contains(where: { any($0, of: "=\0") })
    }

    /// `validate_path_pattern`: a root with a known placeholder, no `..`.
    static func pathPattern(_ path: String) -> Bool {
        let s = Scalars(path.unicodeScalars)
        let home = homePrefixes.contains { prefix in
            guard let rest = tail(s, after: prefix) else { return false }
            return rest.isEmpty || rest.first == "/" || rest.first == "\\"
        }
        if home || s.isEmpty || s.contains(where: { any($0, of: "\0*") }) { return false }
        if let rest = placeholders.lazy.compactMap({ tail(s, after: $0) }).first {
            if (!rest.isEmpty && rest.first != "/") || has(rest, "${") { return false }
        } else if has(s, "${") {
            return false
        }
        return !s.split(separator: "/", omittingEmptySubsequences: false).contains { Scalars($0) == [".", "."] }
    }

    /// `valid_host_name`: 1 to 128 of `[A-Za-z0-9_.:-]`, without `..`.
    static func hostName(_ name: Scalars) -> Bool {
        (1...128).contains(name.count) && name.allSatisfy { alphanumeric($0) || any($0, of: "_.:-") }
            && !has(name, "..")
    }

    /// `capabilities.host`: a name, or a prefix of one ending in `*`.
    static func hostFunction(_ name: String) -> Bool {
        let s = Scalars(name.unicodeScalars)
        guard s.last == "*" else { return hostName(s) }
        let prefix = Scalars(s.dropLast())
        return prefix.isEmpty || hostName(prefix)
    }

    /// `openUrl.schemes`: a URL scheme.
    static func urlScheme(_ scheme: String) -> Bool {
        let s = Scalars(scheme.unicodeScalars)
        guard let first = s.first, ("a"..."z").contains(first) || ("A"..."Z").contains(first) else { return false }
        return s.allSatisfy { alphanumeric($0) || any($0, of: "+-.") }
    }

    /// `http_grant`: whether NSH reads a `network.http` entry. Each key but
    /// `host` and `port` takes a string or a list of them.
    static func httpEntry(_ entry: StrictJSON) -> Bool {
        func list(_ key: String) -> [String]? {
            switch entry[key] {
            case nil: return []
            case .string(let s)?: return [s]
            case .array(let items)?:
                var out: [String] = []
                for item in items {
                    guard case .string(let s) = item else { return nil }
                    out.append(s)
                }
                return out
            default: return nil
            }
        }
        guard case .string(let host) = entry["host"], hostPattern(host), let methods = list("methods"),
            methods.allSatisfy({ m in
                !m.unicodeScalars.isEmpty
                    && m.unicodeScalars.allSatisfy { ("a"..."z").contains($0) || ("A"..."Z").contains($0) || $0 == "-" }
            })
        else { return false }
        for key in ["scheme", "schemes"] {
            guard let schemes = list(key), schemes.allSatisfy({ oneOf(httpSchemes)(asciiLower($0)) }) else {
                return false
            }
        }
        if let port = entry["port"] {
            guard case .number(let text) = port, text.unicodeScalars.allSatisfy({ ("0"..."9").contains($0) }),
                let n = Int(text), (1...65535).contains(n)
            else { return false }
        }
        for key in ["paths", "pathPrefix", "pathPrefixes", "path_prefixes"] {
            guard let paths = list(key), paths.allSatisfy(httpPath) else { return false }
        }
        return true
    }

    /// A `network.http` path or prefix: from `/`, without `*`, `?` or `#`,
    /// and no `.` or `..` segment as a URL parser splits it (`path_as_sent`).
    static func httpPath(_ path: String) -> Bool {
        let s = Scalars(path.unicodeScalars)
        guard s.first == "/", !s.contains(where: { any($0, of: "*?#") }) else { return false }
        let sent = s.filter { !any($0, of: "\t\n\r") }.map { $0 == "\\" ? "/" : $0 }
        return !sent.split(separator: "/", omittingEmptySubsequences: false).contains { segment in
            let low = lower(Scalars(segment))
            var decoded: Scalars = []
            var i = 0
            while i < low.count {
                if i + 2 < low.count, low[i] == "%", low[i + 1] == "2", low[i + 2] == "e" {
                    decoded.append(".")
                    i += 3
                } else {
                    decoded.append(low[i])
                    i += 1
                }
            }
            return decoded == ["."] || decoded == [".", "."]
        }
    }

    // MARK: Comparing

    /// The same Unicode scalars: Swift's `==` would equate canonically
    /// equivalent strings, which NSH tells apart.
    static func same(_ a: String, _ b: String) -> Bool {
        a.unicodeScalars.elementsEqual(b.unicodeScalars)
    }

    static func listed(_ declared: [String], within grant: [String]) -> Bool {
        declared.allSatisfy { name in grant.contains { same($0, name) } }
    }

    static func some(_ declared: Some, within grant: Some) -> Bool {
        guard let grant else { return true }
        guard let declared else { return false }
        return listed(declared, within: grant)
    }

    /// `windows.levels`: NSH reads every level in an empty list but
    /// `screenSaver`, which a grant allows only by naming it.
    static func levels(_ declared: Some, within grant: Some) -> Bool {
        guard grant != nil else { return !(declared ?? []).contains { same($0, "screenSaver") } }
        return some(declared, within: grant)
    }

    static func hosts(_ declared: [String], within grant: [String]) -> Bool {
        grant.contains { same($0, "*") } || listed(declared, within: grant)
    }

    /// `nsh/host` functions: a name, or a prefix ending in `*`.
    static func hostFunctions(_ declared: [String], within grant: [String]) -> Bool {
        func prefix(_ s: String) -> [Unicode.Scalar]? {
            s.unicodeScalars.last == "*" ? Array(s.unicodeScalars.dropLast()) : nil
        }
        return declared.allSatisfy { name in
            let wanted = prefix(name) ?? Array(name.unicodeScalars)
            return grant.contains { g in
                if let p = prefix(g) { return wanted.starts(with: p) }
                return same(g, name)
            }
        }
    }
}
