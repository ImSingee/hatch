import AppIntents
import Foundation
import HatchAppCore
import HatchShellCore

// The Apps' actions in the Shortcuts app and Siri (`docs/app-actions.md`).
// What an intent shows is fixed as the app is built, so one intent stands
// for every action of every App, with one field per type of input. A saved
// shortcut keeps the names of the intents and their fields and the ids of
// the entities: they do not change.

/// An action of an App. Its id is `ShortcutActionID.string`.
@available(iOS 17.2, *)
struct AppActionEntity: AppEntity {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(
        name: LocalizedStringResource("actionType", defaultValue: "Action"))
    static let defaultQuery = AppActionQuery()

    let id: String
    let item: ShortcutItem<ShortcutActionID>

    init(_ item: ShortcutItem<ShortcutActionID>) {
        id = item.id.string
        self.item = item
    }

    var displayRepresentation: DisplayRepresentation { item.representation }
}

@available(iOS 17.2, *)
struct AppActionQuery: EntityStringQuery {
    /// One entity per id, whatever became of it: a saved shortcut then runs
    /// and says what is wrong.
    @MainActor
    func entities(for identifiers: [String]) async throws -> [AppActionEntity] {
        let ids = identifiers.compactMap(ShortcutActionID.init)
        return (HatchHost.ready()?.actions?.actions(ids) ?? []).map(AppActionEntity.init)
    }

    @MainActor
    func suggestedEntities() async throws -> [AppActionEntity] {
        guard let actions = HatchHost.ready()?.actions else { return [] }
        await actions.renew()
        return actions.actions().map(AppActionEntity.init)
    }

    @MainActor
    func entities(matching string: String) async throws -> [AppActionEntity] {
        (HatchHost.ready()?.actions?.actions(matching: string) ?? []).map(AppActionEntity.init)
    }
}

/// The options of the chosen action's `choice`.
@available(iOS 17.2, *)
struct AppActionChoices: DynamicOptionsProvider {
    @IntentParameterDependency<RunAppActionIntent>(\.$action) var intent

    @MainActor
    func results() async throws -> [String] {
        guard let id = intent?.action.item.id else { return [] }
        return HatchHost.ready()?.actions?.options(id) ?? []
    }
}

@available(iOS 17.2, *)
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

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let id = action.item.id
        guard let actions = HatchHost.ready()?.actions else {
            throw AppActionError(failure: .couldNot, app: nil, host: id.app.host)
        }
        let result = try await actions.run(
            id,
            fields: AppAction.Fields(
                text: text, number: number, date: date.map { AppAction.stamp($0) }, choice: choice)
        ) { input, fields in
            try await ask(input, &fields)
        }
        let said = AppActionText.answer(result.say, of: result.action.title, unused: result.unused)
        return .result(value: result.value, dialog: IntentDialog(said))
    }

    /// Asks the user in the App's words.
    @MainActor
    private func ask(_ input: AppAction.Input, _ fields: inout AppAction.Fields) async throws {
        let question: IntentDialog = "\(input.question)"
        switch input.kind {
        case .text: fields.text = try await $text.requestValue(question)
        case .number: fields.number = try await $number.requestValue(question)
        case .date: fields.date = AppAction.stamp(try await $date.requestValue(question))
        case .choice: fields.choice = try await $choice.requestDisambiguation(among: input.options, dialog: question)
        }
    }
}

// The app made for one App opens that App by itself.
#if !HATCH_ONE_APP
    /// An App of an instance. Its id is `ShortcutAppID.string`.
    @available(iOS 17.2, *)
    struct HatchAppEntity: AppEntity {
        static let typeDisplayRepresentation = TypeDisplayRepresentation(
            name: LocalizedStringResource("appType", defaultValue: "App"))
        static let defaultQuery = HatchAppQuery()

        let id: String
        let item: ShortcutItem<ShortcutAppID>

        init(_ item: ShortcutItem<ShortcutAppID>) {
            id = item.id.string
            self.item = item
        }

        var displayRepresentation: DisplayRepresentation { item.representation }
    }

    @available(iOS 17.2, *)
    struct HatchAppQuery: EntityStringQuery {
        @MainActor
        func entities(for identifiers: [String]) async throws -> [HatchAppEntity] {
            let ids = identifiers.compactMap(ShortcutAppID.init)
            return (HatchHost.ready()?.actions?.apps(ids) ?? []).map(HatchAppEntity.init)
        }

        @MainActor
        func suggestedEntities() async throws -> [HatchAppEntity] {
            guard let actions = HatchHost.ready()?.actions else { return [] }
            await actions.renew()
            return actions.apps().map(HatchAppEntity.init)
        }

        @MainActor
        func entities(matching string: String) async throws -> [HatchAppEntity] {
            (HatchHost.ready()?.actions?.apps(matching: string) ?? []).map(HatchAppEntity.init)
        }
    }

    @available(iOS 17.2, *)
    struct OpenAppIntent: OpenIntent {
        static let title = LocalizedStringResource("openAppTitle", defaultValue: "Open App")
        static let description = IntentDescription(
            LocalizedStringResource("openAppDescription", defaultValue: "Opens one of your Apps."))

        @Parameter(title: LocalizedStringResource("appType", defaultValue: "App")) var target: HatchAppEntity

        static var parameterSummary: some ParameterSummary { Summary("Open \(\.$target)") }

        @MainActor
        func perform() async throws -> some IntentResult {
            let id = target.item.id
            guard let host = HatchHost.ready(), let actions = host.actions else {
                throw AppActionError(failure: .couldNot, app: nil, host: id.host)
            }
            host.openApp(try await actions.address(id), on: id.origin)
            return .result()
        }
    }
#endif

/// What Siri knows without a shortcut of the user's. The system asks for the
/// app's name in each phrase.
@available(iOS 17.2, *)
struct HatchShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        #if HATCH_ONE_APP
            AppShortcut(
                intent: RunAppActionIntent(), phrases: ["\(\.$action) in \(.applicationName)"],
                shortTitle: LocalizedStringResource("runActionTitle", defaultValue: "Run App Action"),
                systemImageName: "play.fill")
        #else
            AppShortcut(
                intent: RunAppActionIntent(), phrases: ["Run \(\.$action) in \(.applicationName)"],
                shortTitle: LocalizedStringResource("runActionTitle", defaultValue: "Run App Action"),
                systemImageName: "play.fill")
            AppShortcut(
                intent: OpenAppIntent(), phrases: ["Open \(\.$target) in \(.applicationName)"],
                shortTitle: LocalizedStringResource("openAppTitle", defaultValue: "Open App"),
                systemImageName: "square.grid.2x2")
        #endif
    }
}

@available(iOS 17.2, *)
extension ShortcutItem {
    var representation: DisplayRepresentation {
        // Its bytes: the system does not get at a file of this app's.
        let icon = icon.flatMap { try? Data(contentsOf: $0) }
        return DisplayRepresentation(
            title: "\(title)", subtitle: subtitle.map { "\($0)" },
            image: icon.map { DisplayRepresentation.Image(data: $0) } ?? .init(systemName: "app"))
    }
}

/// The words of the actions. The system looks them up: an answer in Siri's
/// language, as its own words around it.
enum AppActionText {
    /// This app's name, as under its icon.
    static let hatch = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "Hatch"

    /// What a run ends with. The system shows an empty box for no words at
    /// all, so an App that says nothing gets some.
    static func answer(_ say: String?, of action: String, unused: [AppAction.Input.Kind]) -> LocalizedStringResource {
        let say = say.flatMap { $0.allSatisfy(\.isWhitespace) ? nil : $0 }
        // A line break of the format itself is shown as a space.
        let line = "\n"
        return unused.reduce(say.map { "\($0)" } ?? done(action)) { "\($0)\(line)\(self.unused($1, by: action))" }
    }

    static func done(_ action: String) -> LocalizedStringResource {
        LocalizedStringResource("actionDone", defaultValue: "Done: \(action)")
    }

    static func unused(_ kind: AppAction.Input.Kind, by action: String) -> LocalizedStringResource {
        let field: LocalizedStringResource =
            switch kind {
            case .text: "inputText"
            case .number: "inputNumber"
            case .date: "inputDate"
            case .choice: "inputChoice"
            }
        return LocalizedStringResource("actionUnused", defaultValue: "\(action) does not use \(field).")
    }
}

/// Only an error of this kind keeps its words on the way to the user.
extension AppActionError: @retroactive CustomLocalizedStringResourceConvertible {
    public var localizedStringResource: LocalizedStringResource {
        let app = app ?? host
        let hatch = AppActionText.hatch
        switch failure {
        case .said(let words): return "\(words)"
        case .couldNot: return LocalizedStringResource("actionCouldNot", defaultValue: "\(app) could not do this.")
        case .tooMuch: return LocalizedStringResource("actionTooMuch", defaultValue: "\(app) returned too much.")
        case .reopen: return LocalizedStringResource("actionReopen", defaultValue: "Reopen \(app) to use this action.")
        case .tooLong: return LocalizedStringResource("actionTooLong", defaultValue: "\(app) took too long.")
        case .gone: return LocalizedStringResource("actionGone", defaultValue: "\(app) no longer offers this action.")
        case .noApp: return LocalizedStringResource("actionNoApp", defaultValue: "\(app) cannot be opened any more.")
        case .signedOut:
            return LocalizedStringResource("actionSignedOut", defaultValue: "Sign in to \(host) in \(hatch).")
        case .expired: return LocalizedStringResource("actionExpired", defaultValue: "Open \(hatch) and sign in again.")
        case .unreachable:
            return LocalizedStringResource("actionUnreachable", defaultValue: "\(hatch) cannot be reached.")
        }
    }
}
