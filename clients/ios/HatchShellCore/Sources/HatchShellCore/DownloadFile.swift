import Foundation

/// The files the user downloads (`docs/platform-ui-host.md`, "Downloads"):
/// which addresses of the instance get the session, and what a file is
/// called. The rules of the desktop host
/// (`clients/desktop/crates/core/src/downloads.rs`).
public enum DownloadFile {
    /// The longest name, in bytes.
    static let longest = 240

    /// The address of a file `origin` serves to a signed-in user (`url.open`
    /// with `download`): a file of a chat, or an App's archive. No other page
    /// of the instance gets the session in a download.
    public static func address(_ value: String, origin: String) -> URL? {
        guard value.utf8.count <= 8192, value.hasPrefix(origin + "/"), let url = URL(string: value),
            let components = URLComponents(string: value), components.user == nil, components.password == nil
        else { return nil }
        let segments = components.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: false).dropFirst()
        func isId(_ value: Substring) -> Bool {
            (1...256).contains(value.utf8.count)
                && value.utf8.allSatisfy {
                    (0x30...0x39).contains($0) || (0x41...0x5a).contains($0) || (0x61...0x7a).contains($0)
                        || $0 == 0x5f || $0 == 0x2d
                }
        }
        let path = Array(segments)
        guard path.count == 4, path[0] == "api" else { return nil }
        let id = path[1] == "agent" && path[2] == "attachments" ? path[3] : path[1] == "app" && path[3] == "download" ? path[2] : ""
        return isId(id) ? url : nil
    }

    /// The name a file called `suggested` is saved under: its last component,
    /// without what would hide the file or its real ending, or `download`.
    public static func name(_ suggested: String) -> String {
        // By scalar: a separator and a combining mark after it are one Character.
        let last = suggested.unicodeScalars.split(omittingEmptySubsequences: false) { $0 == "/" || $0 == "\\" }.last
        var kept = String.UnicodeScalarView()
        kept.append(contentsOf: (last ?? kept[...]).filter { !unseen($0) })
        let name = String(kept).trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty || name.unicodeScalars.first == "." ? "download" : shortened(name)
    }

    /// Control characters, and those that change the order the others show in
    /// (`photo<RLO>gpj.exe` would read as `photoexe.jpg`).
    private static func unseen(_ scalar: Unicode.Scalar) -> Bool {
        scalar.properties.generalCategory == .control
            || [0x200e, 0x200f].contains(scalar.value) || (0x202a...0x202e).contains(scalar.value)
            || (0x2066...0x2069).contains(scalar.value)
    }

    /// `name` within `longest`, its ending kept.
    private static func shortened(_ name: String) -> String {
        guard name.utf8.count > longest else { return name }
        let ending = name.lastIndex(of: ".").map { String(name[$0...]) }.flatMap { $0.utf8.count <= 32 ? $0 : nil } ?? ""
        var stem = name.dropLast(ending.count)
        while stem.utf8.count > longest - ending.utf8.count { stem.removeLast() }
        return stem + ending
    }

    /// Whether a `content-disposition` header says its answer is a file.
    public static func isAttachment(_ header: String) -> Bool {
        header.prefix { $0 != ";" }.trimmingCharacters(in: .whitespaces).lowercased() == "attachment"
    }

    /// Whether the answer of an App's backend is a file: it says so
    /// (`disposition`), or is of a `type` that is neither a page nor what an
    /// action answers.
    public static func isFile(disposition: String?, type: String?) -> Bool {
        if let disposition, isAttachment(disposition) { return true }
        let essence = (type ?? "").prefix { $0 != ";" }.trimmingCharacters(in: .whitespaces).lowercased()
        return !essence.isEmpty
            && !["text/html", "application/xhtml+xml", "application/json", "text/plain"].contains(essence)
    }

    /// The file name a `content-disposition` header gives, if any.
    public static func suggested(_ header: String) -> String? {
        var plain: String?
        for parameter in parameters(header) {
            guard let equals = parameter.firstIndex(of: "=") else { continue }
            let key = parameter[..<equals].trimmingCharacters(in: .whitespaces).lowercased()
            let value = parameter[parameter.index(after: equals)...].trimmingCharacters(in: .whitespaces)
            if key == "filename*" {
                // RFC 5987: it goes before the plain one.
                let parts = value.split(separator: "'", maxSplits: 2, omittingEmptySubsequences: false)
                if parts.count == 3, parts[0].lowercased() == "utf-8" { return percentDecoded(parts[2]) }
            } else if key == "filename" {
                let quoted = value.count >= 2 && value.hasPrefix("\"") && value.hasSuffix("\"")
                plain = quoted
                    ? value.dropFirst().dropLast().replacingOccurrences(of: "\\\"", with: "\"")
                        .replacingOccurrences(of: "\\\\", with: "\\")
                    : value
            }
        }
        return plain
    }

    /// The parameters of a header, split at the semicolons outside quotes.
    private static func parameters(_ header: String) -> [String] {
        var parts = [""]
        var quoted = false
        var escaped = false
        for character in header {
            if escaped {
                escaped = false
            } else if character == "\\", quoted {
                escaped = true
            } else if character == "\"" {
                quoted.toggle()
            } else if character == ";", !quoted {
                parts.append("")
                continue
            }
            parts[parts.count - 1].append(character)
        }
        return parts
    }

    private static func percentDecoded(_ value: Substring) -> String {
        var bytes: [UInt8] = []
        var rest = Array(value.utf8)[...]
        while let first = rest.first {
            if first == UInt8(ascii: "%"), rest.count >= 3,
                let byte = UInt8(String(decoding: rest.dropFirst().prefix(2), as: UTF8.self), radix: 16)
            {
                bytes.append(byte)
                rest = rest.dropFirst(3)
            } else {
                bytes.append(first)
                rest = rest.dropFirst()
            }
        }
        return String(decoding: bytes, as: UTF8.self)
    }
}
