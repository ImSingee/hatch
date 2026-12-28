import Foundation

/// What the user may pick.
public struct DevicePick: Equatable, Sendable {
    /// The photo library, instead of the files.
    public var photos: Bool
    /// `text/csv`, `image/*` or `.csv`; none is any file. For photos,
    /// `image/*` and maybe `video/*`.
    public var types: [String]
    public var multiple: Bool

    public init(photos: Bool, types: [String], multiple: Bool) {
        self.photos = photos
        self.types = types
        self.multiple = multiple
    }
}

/// A checked call of `device` in `@hatch/app/native`
/// (`docs/app-native-runtime.md`, "Files, links, the clipboard and sharing").
public enum DeviceCall: Equatable, Sendable {
    /// What a saved or shared file is made of.
    public enum Source: Equatable, Sendable {
        /// A path of the App's webhook.
        case backend(String)
        /// What the App made; `type` is its media type as the App wrote it,
        /// empty when it gave none.
        case content(Data, type: String = "")
    }

    case pick(DevicePick)
    case read(id: String)
    case upload(transfer: String, id: String, path: String, method: String)
    case save(transfer: String, from: Source, name: String?)
    case cancel(transfer: String)
    case release(ids: [String])
    case open(URL)
    case copy(String)
    /// A text, a link or both.
    case share(text: String?, url: URL?)
    /// A file the user picked.
    case sharePicked(transfer: String, id: String)
    case shareFile(transfer: String, from: Source, name: String?)

    /// The most a file the App reads or makes itself may hold.
    public static let maxContent = 8 * 1024 * 1024
    static let maxTypes = 20
    /// In UTF-16 units.
    static let maxText = 262_144
    static let maxId = 64
    static let maxName = 1024
    static let maxLink = 8192

    /// Why a call is not made.
    public struct Refusal: Error, Equatable, Sendable {
        public let code: String
        public let message: String
        public init(_ code: String, _ message: String) {
            self.code = code
            self.message = message
        }
        public var envelope: [String: Any] { HostBridge.refuse(code, message) }
    }

    /// Checks call `name`, one of `HostCalls.deviceNames`.
    static func plan(_ name: String, _ input: [String: Any]) throws -> DeviceCall {
        func invalid(_ shape: String) -> Refusal { Refusal("invalid_argument", "\(name) needs \(shape).") }
        // Absent and null are the same.
        func given(_ key: String) -> Any? { input[key].flatMap { $0 is NSNull ? nil : $0 } }
        func text(_ key: String, _ shape: String) throws -> String {
            guard let text = given(key) as? String else { throw invalid(shape) }
            return text
        }
        func flag(_ key: String, _ shape: String) throws -> Bool {
            guard let value = given(key) else { return false }
            guard JSON.isBool(value), let flag = value as? Bool else { throw invalid(shape) }
            return flag
        }
        func transfer(_ shape: String) throws -> String {
            let id = try text("transfer", shape)
            guard (1...maxId).contains(id.utf8.count) else { throw invalid(shape) }
            return id
        }
        // A file of the backend or of the App's making, and its name.
        func outgoing(_ shape: String) throws -> (Source, String?) {
            let file = given("name") == nil ? nil : try text("name", shape)
            if let file, !(1...maxName).contains(file.utf8.count) { throw invalid(shape) }
            let type = given("type") == nil ? "" : try text("type", shape)
            if given("path") != nil {
                guard given("content") == nil else { throw invalid(shape) }
                return (.backend(try text("path", shape)), file)
            }
            let content = try text("content", shape)
            guard file != nil else { throw invalid(shape) }
            let tooLarge = Refusal("too_large", "An App hands over at most 8 MiB.")
            // Base64 has four signs for three bytes; what is far too long is
            // not decoded at all.
            guard content.utf8.count / 4 * 3 <= maxContent + 2 else { throw tooLarge }
            guard let bytes = Data(base64Encoded: content) else { throw invalid("content as base64") }
            guard bytes.count <= maxContent else { throw tooLarge }
            return (.content(bytes, type: type), file)
        }
        switch name {
        case "hatch.files.pick":
            let shape = "{ source, types?, videos?, multiple? }, at most 20 types such as text/csv, image/* or .csv"
            let source = try text("source", shape)
            var types: [String] = []
            if let value = given("types") {
                guard let list = value as? [Any], list.count <= maxTypes else { throw invalid(shape) }
                types = try list.map {
                    guard let type = $0 as? String, isType(type) else { throw invalid(shape) }
                    return type
                }
            }
            let (videos, multiple) = (try flag("videos", shape), try flag("multiple", shape))
            switch source {
            case "files": return .pick(DevicePick(photos: false, types: types, multiple: multiple))
            case "photos":
                return .pick(
                    DevicePick(photos: true, types: ["image/*"] + (videos ? ["video/*"] : []), multiple: multiple))
            default: throw invalid(shape)
            }
        case "hatch.files.read": return .read(id: try text("id", "{ id }"))
        case "hatch.files.upload":
            let shape = "{ transfer, id, path, method }"
            let method = try text("method", shape)
            guard method == "POST" || method == "PUT" else { throw invalid(shape) }
            return .upload(
                transfer: try transfer(shape), id: try text("id", shape), path: try text("path", shape), method: method)
        case "hatch.files.save":
            let shape = "{ transfer, path, name? } or { transfer, name, type?, content }"
            let id = try transfer(shape)
            let (source, file) = try outgoing(shape)
            return .save(transfer: id, from: source, name: file)
        case "hatch.files.cancel": return .cancel(transfer: try transfer("{ transfer }"))
        case "hatch.files.release":
            guard let ids = given("ids") as? [Any] else { throw invalid("{ ids }") }
            return .release(ids: ids.compactMap { $0 as? String })
        case "hatch.links.open":
            guard let url = link(try text("url", "{ url }")) else {
                throw Refusal("not_allowed", "An App opens http(s), mailto and tel links only.")
            }
            return .open(url)
        case "hatch.clipboard.write":
            let text = try text("text", "{ text }")
            guard text.utf16.count <= maxText else {
                throw Refusal("too_large", "At most \(maxText) characters go on the clipboard.")
            }
            return .copy(text)
        case "hatch.share.open":
            let shape = "{ text?, url? }, { transfer, id }, { transfer, path, name? } or "
                + "{ transfer, name, type?, content }"
            let isWords = given("text") != nil || given("url") != nil
            let isPicked = given("id") != nil
            let isFile = given("path") != nil || given("content") != nil
            guard [isWords, isPicked, isFile].filter({ $0 }).count == 1 else { throw invalid(shape) }
            if isPicked { return .sharePicked(transfer: try transfer(shape), id: try text("id", shape)) }
            if isFile {
                let id = try transfer(shape)
                let (source, file) = try outgoing(shape)
                return .shareFile(transfer: id, from: source, name: file)
            }
            let words = given("text") == nil ? nil : try text("text", shape)
            let address = given("url") == nil ? nil : try text("url", shape)
            guard words != "" else { throw invalid(shape) }
            guard (words ?? "").utf16.count <= maxText else {
                throw Refusal("too_large", "At most \(maxText) characters are shared.")
            }
            let url = address.flatMap(link)
            guard address == nil || ["http", "https"].contains(url?.scheme?.lowercased()) else {
                throw Refusal("not_allowed", "An App shares http(s) links only.")
            }
            return .share(text: words, url: url)
        default: throw Refusal("unimplemented", "\(name) is not a host function.")
        }
    }

    /// `text/csv`, `image/*` or `.csv`.
    private static func isType(_ value: String) -> Bool {
        func word(_ text: Substring, _ longest: Int) -> Bool {
            (1...longest).contains(text.utf8.count)
                && text.unicodeScalars.allSatisfy {
                    ("a"..."z").contains($0) || ("A"..."Z").contains($0) || ("0"..."9").contains($0)
                        || "_.+-".unicodeScalars.contains($0)
                }
        }
        if value.hasPrefix(".") { return word(value.dropFirst(), 31) && !value.hasPrefix("..") }
        let parts = value.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false)
        return parts.count == 2 && word(parts[0], 60) && (parts[1] == "*" || word(parts[1], 80))
    }

    /// `text` as a link an App may have the system open: `http(s)` with a
    /// host and no name or password before it, `mailto` and `tel`.
    /// `fixtures/device/links.json` holds every client to it.
    static func link(_ text: String) -> URL? {
        guard text.utf8.count <= maxLink, text.utf8.allSatisfy({ (0x21...0x7e).contains($0) }),
            let colon = text.firstIndex(of: ":"), let url = URL(string: text)
        else { return nil }
        let rest = text[text.index(after: colon)...]
        switch text[..<colon].lowercased() {
        case "mailto", "tel": return rest.isEmpty ? nil : url
        case "http", "https":
            guard rest.hasPrefix("//") else { return nil }
            let host = rest.dropFirst(2).prefix { !"/?#".contains($0) }
            guard !host.isEmpty, !host.contains("@"), !host.contains("\\"), url.host?.isEmpty == false else { return nil }
            return url
        default: return nil
        }
    }
}

/// What does the calls of `device` for one App session.
public protocol DeviceCallHandler: Sendable {
    /// Answers with an envelope.
    func call(_ call: DeviceCall) async -> [String: Any]
}
