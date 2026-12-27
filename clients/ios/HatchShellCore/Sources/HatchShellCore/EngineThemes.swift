import Foundation
import HatchAppCore

/// A theme as an instance answers it (`GET /api/theme/native`).
public struct NativeTheme: Equatable, Sendable {
    /// The answer, as it is kept for the next start.
    let answer: Data
    /// Another one whenever the theme is.
    public let key: String
    public let ground: ThemeGround

    /// Nil for an answer with no usable theme.
    init?(_ answer: Data) {
        guard let object = Self.object(answer), let key = object["key"] as? String,
            let theme = object["theme"] as? [String: Any], let vars = theme["cssVars"] as? [String: Any],
            let colors = vars["light"] as? [String: Any]
        else { return nil }
        self.answer = answer
        self.key = key
        ground = ThemeGround(
            background: colors["background"] as? String, isDark: object["appearance"] as? String == "dark")
    }

    /// As NSH draws it (`cssVars`).
    public var nsh: [String: Any] { Self.object(answer)?["theme"] as? [String: Any] ?? [:] }

    /// The same as text, as an App reads it (`hatch.theme.get`).
    public var json: String? {
        (try? JSONSerialization.data(withJSONObject: nsh)).flatMap { String(data: $0, encoding: .utf8) }
    }

    private static func object(_ data: Data) -> [String: Any]? {
        (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    public static func == (one: Self, other: Self) -> Bool { one.key == other.key }
}

/// What a theme is drawn on where nothing is drawn yet, and whether what the
/// system draws over it (the status bar) is light.
public struct ThemeGround: Equatable, Sendable {
    /// Red, green and blue, 0 to 255.
    public let red, green, blue: Int
    public let isDark: Bool

    /// The built-in theme's: the picker's, and an instance's whose theme was
    /// not read.
    public static let builtIn = ThemeGround(background: nil, isDark: false)

    /// The built-in color for a `background` that is not `#RRGGBB`.
    init(background: String?, isDark: Bool) {
        let digits = background.flatMap { $0.hasPrefix("#") && $0.count == 7 ? $0.dropFirst() : nil }
        let color = digits.flatMap { $0.allSatisfy(\.isHexDigit) ? Int($0, radix: 16) : nil } ?? 0xEDEBE6
        (red, green, blue) = (color >> 16, color >> 8 & 0xFF, color & 0xFF)
        self.isDark = isDark
    }
}

/// The themes one signed-in engine and its App sessions are drawn in
/// (`docs/app-native-runtime.md`, "Themes in the native hosts"): the user's
/// own, and that of each native App, which is the user's own until they give
/// the App another.
@MainActor
public final class EngineThemes {
    /// What is known of one theme.
    private struct Entry {
        var theme: NativeTheme?
        /// The read `theme` came from, and the newest one, by their numbers.
        var kept = 0
        var newest = 0
        /// The newest read, and how many are under way.
        var read: Task<Void, Never>?
        var underWay = 0
    }

    /// The App the platform UI is drawn as: in the app made for one App.
    let own: String?
    private let origin: String
    private let client: InstanceClient
    private let token: () -> String?
    /// The account's own directory, which a sign-out takes away.
    private let directory: URL?
    /// By App id; nil for the user's own.
    private var entries: [String?: Entry] = [:]
    /// How many reads began: a higher number is a later one, whatever it
    /// reads.
    private var reads = 0
    /// The App that has the whole screen, as the platform UI says.
    private var shown: String?
    private var stopped = false

    /// The platform UI's theme was read.
    var ownRead: (NativeTheme) -> Void = { _ in }
    /// The theme of an App changed.
    var appChanged: (_ appId: String, NativeTheme) -> Void = { _, _ in }
    /// What the status bar lies on, and what shows until something is drawn.
    var groundRead: (ThemeGround) -> Void = { _ in }

    init(origin: String, own: String?, client: InstanceClient, directory: URL?, token: @escaping () -> String?) {
        self.origin = origin
        self.own = own
        self.client = client
        self.directory = directory
        self.token = token
    }

    /// The theme read last for `whose`, by this engine or for an App by one
    /// before it.
    public func current(_ whose: String?) -> NativeTheme? {
        if let theme = entries[whose]?.theme { return theme }
        guard !stopped, let file = file(whose), let data = try? Data(contentsOf: file), let theme = NativeTheme(data)
        else { return nil }
        entries[whose, default: Entry()].theme = theme
        return theme
    }

    /// The theme an App starts in: its own as far as it is known, else the
    /// user's.
    public func starting(_ appId: String) -> NativeTheme? { current(appId) ?? current(own) }

    /// The theme of an App: the one read last at once, which is why an App
    /// that starts begins a read of its own (`startsApp`), else the first
    /// one. An App whose theme does not read is drawn in the user's.
    public func theme(of appId: String) async -> NativeTheme? {
        if let theme = current(appId) { return theme }
        if entries[appId]?.read == nil { read(appId) }
        await entries[appId]?.read?.value
        if let theme = current(appId) { return theme }
        return await ownTheme()
    }

    /// The platform UI's, once the newest read of it ended.
    func ownTheme() async -> NativeTheme? {
        await entries[own]?.read?.value
        return current(own)
    }

    /// An App starts: its theme is read while its package is checked, once
    /// for all its widgets that start together.
    public func startsApp(_ appId: String) {
        if entries[appId]?.underWay ?? 0 == 0 { read(appId) }
    }

    /// The App that has the whole screen, or none: what the system draws
    /// over it goes with it.
    func shows(_ appId: String?) {
        shown = appId
        tellGround()
        if let appId, current(appId) == nil { startsApp(appId) }
    }

    /// Reads the platform UI's theme, and after it those of `apps` and of the
    /// App that shows. The platform UI hears of its own even if it is the
    /// same (`always`): it asked.
    func refresh(_ apps: Set<String>, always: Bool) {
        read(own, always: always)
        for app in apps.union([shown].compactMap(\.self)) where app != own { read(app) }
    }

    func stop() {
        stopped = true
        for entry in entries.values { entry.read?.cancel() }
    }

    /// Keeps and tells what it reads, unless a read begun after it was kept
    /// or its session ended. A read that brings none ends with the ones
    /// before it: who waits for the newest gets what they bring.
    private func read(_ whose: String?, always: Bool = false) {
        guard !stopped, let token = token() else { return }
        var entry = entries[whose] ?? Entry()
        reads += 1
        entry.newest = reads
        entry.underWay += 1
        let (read, previous) = (reads, entry.read)
        entry.read = Task { [weak self, client, origin] in
            let fetched = await client.theme(origin, token: token, app: whose)
            self?.ended(whose, read, fetched, token: token, always: always)
            if fetched == nil { await previous?.value }
        }
        entries[whose] = entry
    }

    private func ended(_ whose: String?, _ read: Int, _ fetched: NativeTheme?, token: String, always: Bool) {
        entries[whose]?.underWay -= 1
        guard !stopped, let fetched, self.token() == token, read > entries[whose]?.kept ?? 0 else { return }
        let had = current(whose)
        entries[whose]?.kept = read
        entries[whose]?.theme = fetched
        let changed = had != fetched
        if changed { keep(whose, fetched) }
        if whose == own, had != nil {
            if changed { forgetIdle(before: read) } else { readIdle(before: read) }
        }
        if whose == own || whose == shown { tellGround() }
        if whose == own, changed || always { ownRead(fetched) }
        if changed, let whose { appChanged(whose, fetched) }
    }

    /// The Apps a theme is kept for and not read since that `read`: a change
    /// reads those that run at once.
    private func idle(before read: Int) -> Set<String> {
        let folder = directory?.appendingPathComponent(Self.folder).path
        let files = folder.flatMap { try? FileManager.default.contentsOfDirectory(atPath: $0) } ?? []
        let kept = files.map { ($0 as NSString).deletingPathExtension } + entries.keys.compactMap(\.self)
        return Set(kept).filter { $0 != own && entries[$0]?.newest ?? 0 < read }
    }

    /// One of them may have been given a theme, or the one it has was edited.
    private func readIdle(before read: Int) {
        for appId in idle(before: read) where current(appId) != nil { self.read(appId) }
    }

    /// The user has another theme, and so has each App they gave none: what
    /// was read of the Apps before is not what they start in now. The one
    /// that shows is read again, as is one that is being read.
    private func forgetIdle(before read: Int) {
        for appId in idle(before: read) {
            if let file = file(appId) { try? FileManager.default.removeItem(at: file) }
            guard let entry = entries[appId] else { continue }
            entries[appId]?.theme = nil
            entries[appId]?.kept = read
            if entry.underWay > 0 || appId == shown { self.read(appId) } else { entries[appId]?.read = nil }
        }
    }

    /// Tells what the status bar lies on now, if a theme says.
    func tellGround() {
        if let theme = shown.flatMap(current) ?? current(own) { groundRead(theme.ground) }
    }

    private static let folder = ".themes"

    private func file(_ whose: String?) -> URL? {
        guard let whose, AppScope.isAppId(whose) else { return nil }
        return directory?.appendingPathComponent("\(Self.folder)/\(whose).json")
    }

    private func keep(_ whose: String?, _ theme: NativeTheme) {
        guard let file = file(whose) else { return }
        // Without the file, the next start waits for its first read.
        try? FileManager.default.createDirectory(
            at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? theme.answer.write(to: file, options: .atomic)
    }
}
