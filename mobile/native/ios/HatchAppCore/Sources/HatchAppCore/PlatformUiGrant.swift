import Foundation

/// What a capability declaration or grant allows, as NSH 0.7.0 reads it:
/// check 5 of `docs/platform-ui-host.md` ("How check 5 reads
/// capabilities" lists every leaf). `scripts/grant.ts` and the Kotlin core
/// read the same way; `packages/hatch-platform-ui/grant-vectors.json` holds
/// the vectors all three run, which `packages/hatch-nshpkg` checks against
/// NSH itself. A declaration NSH would not read whole (an unknown
/// capability or key, a value of another type) is refused, though NSH would
/// drop what it cannot read: the check does not depend on the runtime.
public struct PlatformUiGrant: Sendable {
    /// Where a declaration cannot be read.
    public struct Refused: Error, Equatable {
        public let path: String
    }

    /// The keys NSH 0.7.0 reads in each object of `capabilities`, in its order.
    public static let keys: [String: [String]] = [
        "capabilities": [
            "windows", "network", "webview", "statusBar", "clipboard", "picker", "share", "speech",
            "notifications", "audio", "application", "homeDir", "openUrl", "process", "fs", "host",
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
        "statusBar", "clipboard", "picker", "share", "speech", "notifications", "audio", "application", "homeDir",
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
    /// `capabilities`. Nil when it is not plain JSON or NSH 0.7.0 would not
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
                kinds: try Self.someOrAll(s["kinds"], "windows.kinds"),
                levels: try Self.someOrAll(s["levels"], "windows.levels"), max: max,
                overlay: try Self.flag(s["overlay"], "windows.overlay"))
        }

        let n = try caps["network"].map { try Self.section($0, "network", Self.keys["network"]!) } ?? .object([])
        hosts = try Self.names(n["hosts"], "network.hosts")
        var http: [(host: String, key: String)] = []
        if let list = n["http"] {
            guard case .array(let entries) = list else { throw Refused(path: "network.http") }
            let known = Self.keys["network.http[]"]!
            for entry in entries {
                // An entry is refused whole, at the list: NSH drops it whole.
                guard let members = entry.members,
                    members.allSatisfy({ m in known.contains { Self.same($0, m.key) } }),
                    case .string(let host) = entry["host"]
                else { throw Refused(path: "network.http") }
                http.append((host, Self.canonical(entry)))
            }
        }
        self.http = http
        sockets = try Self.names(n["sockets"], "network.sockets")

        if let w = caps["webview"] {
            let s = try Self.section(w, "webview", Self.keys["webview"]!)
            webview = WebView(
                hosts: try Self.names(s["hosts"], "webview.hosts"), input: try Self.flag(s["input"], "webview.input"),
                media: try Self.names(s["media"], "webview.media"),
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
            openUrl = .some(try Self.someOrAll(s["schemes"], "openUrl.schemes")?.map(Self.asciiLower))
        }

        let p = try caps["process"].map { try Self.section($0, "process", Self.keys["process"]!) } ?? .object([])
        let f = try caps["fs"].map { try Self.section($0, "fs", Self.keys["fs"]!) } ?? .object([])
        execute = try Self.names(p["execute"], "process.execute")
        exit = try Self.flag(p["exit"], "process.exit")
        env = try Self.names(p["env"], "process.env")
        read = try Self.names(f["read"], "fs.read")
        write = try Self.names(f["write"], "fs.write")

        switch caps["host"] {
        case .bool(true): host = ["*"]
        case .bool(false): host = []
        case let h: host = try Self.names(h, "host")
        }
    }

    /// The first path where `self` allows what `grant` does not, in NSH's order.
    func excess(over grant: PlatformUiGrant) -> String? {
        if let d = windows {
            guard let g = grant.windows else { return "windows" }
            if !Self.some(d.kinds, within: g.kinds) { return "windows.kinds" }
            if !Self.some(d.levels, within: g.levels) { return "windows.levels" }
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

    static func names(_ value: StrictJSON?, _ path: String) throws -> [String] {
        guard let value else { return [] }
        guard case .array(let items) = value else { throw Refused(path: path) }
        return try items.map {
            guard case .string(let s) = $0 else { throw Refused(path: path) }
            return s
        }
    }

    /// A list where none listed means every one (nil).
    static func someOrAll(_ value: StrictJSON?, _ path: String) throws -> Some {
        let list = try names(value, path)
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
