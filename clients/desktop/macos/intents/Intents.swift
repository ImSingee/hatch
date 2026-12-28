import AppIntents
import Foundation

// The Apps' actions in the Shortcuts app and Siri (`docs/app-actions.md`),
// as the iOS client declares them (`AppActionIntents.swift`). What they do,
// and every word known only then, comes from the Rust code
// (`app/src/platform/macos_shortcuts.rs`). A saved shortcut keeps the names of
// the intents and their fields and the ids of the entities: they do not
// change.

/// An action of an App: `<instance origin>#<App id>#<action name>`.
@available(macOS 14.0, *)
struct AppActionEntity: AppEntity {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(
        name: LocalizedStringResource("actionType", defaultValue: "Action"))
    static let defaultQuery = AppActionQuery()

    let id: String
    let item: Hatch.Item

    init(_ item: Hatch.Item) {
        id = item.id
        self.item = item
    }

    var displayRepresentation: DisplayRepresentation { item.representation }
}

@available(macOS 14.0, *)
struct AppActionQuery: EntityStringQuery {
    /// One entity per id, whatever became of it: a saved shortcut then runs
    /// and says what is wrong.
    func entities(for identifiers: [String]) async throws -> [AppActionEntity] {
        try await Hatch.items(.of("actions", ids: identifiers)).map(AppActionEntity.init)
    }

    func suggestedEntities() async throws -> [AppActionEntity] {
        try await Hatch.items(.suggested("actions")).map(AppActionEntity.init)
    }

    func entities(matching string: String) async throws -> [AppActionEntity] {
        try await Hatch.items(.matching("actions", text: string)).map(AppActionEntity.init)
    }
}

/// The options of the chosen action's `choice`.
@available(macOS 14.0, *)
struct AppActionChoices: DynamicOptionsProvider {
    @IntentParameterDependency<RunAppActionIntent>(\.$action) var intent

    func results() async throws -> [String] {
        guard let id = intent?.action.id else { return [] }
        return try await Hatch.ask(Hatch.Request("options", id: id)).options ?? []
    }
}

@available(macOS 14.0, *)
struct RunAppActionIntent: AppIntent {
    static let title = LocalizedStringResource("runActionTitle", defaultValue: "Run App Action")
    static let description = IntentDescription(
        LocalizedStringResource(
            "runActionDescription", defaultValue: "Runs an action of one of your Apps and returns its answer."))
    /// App code runs with the user's session.
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresAuthentication

    @Parameter(title: LocalizedStringResource("actionType", defaultValue: "Action")) var action: AppActionEntity
    @Parameter(title: LocalizedStringResource("inputText", defaultValue: "Text")) var text: String?
    @Parameter(title: LocalizedStringResource("inputNumber", defaultValue: "Number")) var number: Double?
    @Parameter(title: LocalizedStringResource("inputDate", defaultValue: "Date")) var date: Date?
    @Parameter(
        title: LocalizedStringResource("inputChoice", defaultValue: "Choice"), optionsProvider: AppActionChoices())
    var choice: String?

    static var parameterSummary: some ParameterSummary {
        Summary("Run \(\.$action)") {
            \.$text
            \.$number
            \.$date
            \.$choice
        }
    }

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        // Hatch does not end meanwhile, also not while the user is asked.
        let use = try await Hatch.begin()
        defer { Hatch.end(use) }
        var request = Hatch.Request("run", id: action.id)
        request.fields = Hatch.Fields(text: text, number: number, date: date.map(Self.stamp), choice: choice)
        while true {
            let answer = try await Hatch.ask(request)
            if let done = answer.done {
                return .result(value: done.value, dialog: "\(done.dialog)")
            }
            guard let asks = answer.asks else { throw Hatch.Failed.unreadable }
            // Not for somebody else than it was asked for.
            request.user = asks.user
            for input in asks.inputs { try await ask(input, &request.fields!) }
        }
    }

    /// Asks the user in the App's words.
    private func ask(_ input: Hatch.Input, _ fields: inout Hatch.Fields) async throws {
        let question: IntentDialog = "\(input.question)"
        switch input.type {
        case .text: fields.text = try await $text.requestValue(question)
        case .number: fields.number = try await $number.requestValue(question)
        case .date: fields.date = Self.stamp(try await $date.requestValue(question))
        case .choice: fields.choice = try await $choice.requestDisambiguation(among: input.options, dialog: question)
        }
    }

    /// `date` in RFC 3339, in the time zone of the Mac.
    private static func stamp(_ date: Date) -> String {
        let format = ISO8601DateFormatter()
        format.timeZone = .current
        return format.string(from: date)
    }
}

/// An App of an instance: `<instance origin>#<App id>`.
@available(macOS 14.0, *)
struct HatchAppEntity: AppEntity {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(
        name: LocalizedStringResource("appType", defaultValue: "App"))
    static let defaultQuery = HatchAppQuery()

    let id: String
    let item: Hatch.Item

    init(_ item: Hatch.Item) {
        id = item.id
        self.item = item
    }

    var displayRepresentation: DisplayRepresentation { item.representation }
}

@available(macOS 14.0, *)
struct HatchAppQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [HatchAppEntity] {
        try await Hatch.items(.of("apps", ids: identifiers)).map(HatchAppEntity.init)
    }

    func suggestedEntities() async throws -> [HatchAppEntity] {
        try await Hatch.items(.suggested("apps")).map(HatchAppEntity.init)
    }

    func entities(matching string: String) async throws -> [HatchAppEntity] {
        try await Hatch.items(.matching("apps", text: string)).map(HatchAppEntity.init)
    }
}

@available(macOS 14.0, *)
struct OpenAppIntent: OpenIntent {
    static let title = LocalizedStringResource("openAppTitle", defaultValue: "Open App")
    static let description = IntentDescription(
        LocalizedStringResource("openAppDescription", defaultValue: "Opens one of your Apps."))

    @Parameter(title: LocalizedStringResource("appType", defaultValue: "App")) var target: HatchAppEntity

    static var parameterSummary: some ParameterSummary { Summary("Open \(\.$target)") }

    func perform() async throws -> some IntentResult {
        _ = try await Hatch.ask(Hatch.Request("open", id: target.id))
        return .result()
    }
}

/// What Siri knows without a shortcut of the user's. The system asks for the
/// app's name in each phrase.
@available(macOS 14.0, *)
struct HatchShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: RunAppActionIntent(), phrases: ["Run \(\.$action) in \(.applicationName)"],
            shortTitle: LocalizedStringResource("runActionTitle", defaultValue: "Run App Action"),
            systemImageName: "play.fill")
        AppShortcut(
            intent: OpenAppIntent(), phrases: ["Open \(\.$target) in \(.applicationName)"],
            shortTitle: LocalizedStringResource("openAppTitle", defaultValue: "Open App"),
            systemImageName: "square.grid.2x2")
    }
}

@available(macOS 14.0, *)
extension Hatch.Item {
    var representation: DisplayRepresentation {
        // Its bytes: the system does not get at a file of this app's.
        let icon = icon.flatMap { try? Data(contentsOf: URL(fileURLWithPath: $0)) }
        return DisplayRepresentation(
            title: "\(title)", subtitle: subtitle.map { "\($0)" },
            image: icon.map { DisplayRepresentation.Image(data: $0) } ?? .init(systemName: "app"))
    }
}

// MARK: - The Rust side

/// The host, asked in JSON: the request and the answer are `Request` and
/// `Answer` there.
enum Hatch {
    struct Request: Encodable {
        let ask: String
        var id: String?
        var of: String?
        var ids: [String]?
        var text: String?
        var fields: Fields?
        var user: String?
        var use: UInt64?

        init(_ ask: String, id: String? = nil, of: String? = nil) {
            self.ask = ask
            self.id = id
            self.of = of
        }

        static func suggested(_ of: String) -> Request { Request("suggested", of: of) }

        static func matching(_ of: String, text: String) -> Request {
            var request = Request("matching", of: of)
            request.text = text
            return request
        }

        static func of(_ of: String, ids: [String]) -> Request {
            var request = Request("of", of: of)
            request.ids = ids
            return request
        }
    }

    struct Fields: Encodable {
        var text: String?
        var number: Double?
        var date: String?
        var choice: String?
    }

    struct Answer: Decodable {
        let items: [Item]?
        let options: [String]?
        let done: Done?
        let asks: Asks?
        let use: UInt64?
        /// Why not, for the user.
        let failed: String?
    }

    struct Item: Decodable, Sendable {
        let id: String
        let title: String
        let subtitle: String?
        /// A file, a PNG.
        let icon: String?
    }

    struct Done: Decodable {
        let dialog: String
        let value: String
    }

    struct Asks: Decodable {
        let user: String
        let inputs: [Input]
    }

    struct Input: Decodable {
        enum Kind: String, Decodable { case text, number, date, choice }
        let type: Kind
        let question: String
        let options: [String]
    }

    /// Only an error of this kind keeps its words on the way to the user.
    enum Failed: Error, CustomLocalizedStringResourceConvertible {
        case said(String)
        case unreadable

        var localizedStringResource: LocalizedStringResource {
            switch self {
            case .said(let words): "\(words)"
            case .unreadable: "Hatch gave no answer."
            }
        }
    }

    static func items(_ request: Request) async throws -> [Item] {
        try await ask(request).items ?? []
    }

    static func begin() async throws -> UInt64 {
        guard let use = try await ask(Request("begin")).use else { throw Failed.unreadable }
        return use
    }

    static func end(_ use: UInt64) {
        var request = Request("end")
        request.use = use
        guard let request = try? JSONEncoder().encode(request) else { return }
        send(request) { _ in }
    }

    static func ask(_ request: Request) async throws -> Answer {
        let request = try JSONEncoder().encode(request)
        let answer = await withCheckedContinuation { waits in send(request) { waits.resume(returning: $0) } }
        let read = try JSONDecoder().decode(Answer.self, from: answer)
        if let words = read.failed { throw Failed.said(words) }
        return read
    }

    /// Exactly one answer comes, on any thread.
    private static func send(_ request: Data, answer: @escaping @Sendable (Data) -> Void) {
        let context = Unmanaged.passRetained(Waits(answer)).toOpaque()
        request.withUnsafeBytes { bytes in
            hatch_desktop_shortcuts(bytes.bindMemory(to: UInt8.self).baseAddress, bytes.count, context) {
                context, bytes, count in
                let answer = bytes.map { Data(bytes: $0, count: count) } ?? Data()
                Unmanaged<Waits>.fromOpaque(context!).takeRetainedValue().answer(answer)
            }
        }
    }

    private final class Waits: Sendable {
        let answer: @Sendable (Data) -> Void
        init(_ answer: @escaping @Sendable (Data) -> Void) { self.answer = answer }
    }
}

/// `macos/shell/src/lib.rs`. The request is read before it returns.
@_silgen_name("hatch_desktop_shortcuts")
private func hatch_desktop_shortcuts(
    _ request: UnsafePointer<UInt8>?, _ count: Int, _ context: UnsafeMutableRawPointer?,
    _ answer: @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<UInt8>?, Int) -> Void)

/// The Apps or their actions changed: Siri takes the choices of its phrases
/// again.
@_cdecl("hatch_intents_changed")
public func hatchIntentsChanged() {
    if #available(macOS 14.0, *) { HatchShortcuts.updateAppShortcutParameters() }
}
