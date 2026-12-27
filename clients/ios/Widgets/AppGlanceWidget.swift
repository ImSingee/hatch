import AppIntents
import HatchGlance
import HatchGlanceStore
import HatchGlanceUI
import SwiftUI
import WidgetKit

/// A widget of one App on one instance, as the user picks it. Its id is
/// `GlanceWidgetID.string`, which iOS keeps with each placement.
struct AppWidgetEntity: AppEntity {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(name: LocalizedStringResource("widgetType"))
    static let defaultQuery = AppWidgetQuery()

    let id: String
    let app: String
    let detail: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(app)", subtitle: "\(detail)")
    }
}

struct AppWidgetQuery: EntityQuery {
    /// One entity per id, also for a widget that is gone or whose instance
    /// is signed out: the placement keeps what the user chose, and draws it
    /// again when it is back.
    func entities(for identifiers: [String]) async throws -> [AppWidgetEntity] {
        let instances = Glances.store.instances()
        return identifiers.compactMap { id in
            guard let widget = GlanceWidgetID(string: id) else { return nil }
            let instance = instances.first { $0.origin == widget.origin }
            return Self.entity(widget, of: instance, several: instances.count > 1)
        }
    }

    func suggestedEntities() async throws -> [AppWidgetEntity] { Self.all() }

    /// What a placement shows until the user chooses.
    func defaultResult() async -> AppWidgetEntity? {
        guard let id = Glances.store.unchosenWidget() else { return nil }
        return try? await entities(for: [id.string]).first
    }

    private static func all() -> [AppWidgetEntity] {
        let instances = Glances.store.instances()
        return instances.flatMap { instance in
            instance.apps.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }.flatMap { app in
                app.widgets.map {
                    entity(
                        GlanceWidgetID(origin: instance.origin, appId: app.id, widgetId: $0), of: instance,
                        several: instances.count > 1)
                }
            }
        }
    }

    private static func entity(_ id: GlanceWidgetID, of instance: GlanceInstance?, several: Bool) -> AppWidgetEntity {
        let app = instance?.apps.first { $0.id == id.appId }
        var detail = [id.widgetId]
        // Two Apps may have one name; their slugs differ.
        if let app, let instance, instance.apps.filter({ $0.name == app.name }).count > 1 { detail.append(app.slug) }
        // The instance as the app names it: host and port.
        if several { detail.append(id.origin.components(separatedBy: "://").last ?? id.origin) }
        return AppWidgetEntity(id: id.string, app: app?.name ?? id.widgetId, detail: detail.joined(separator: " · "))
    }
}

struct ChooseAppWidget: WidgetConfigurationIntent {
    static let title = LocalizedStringResource("chooseTitle")
    static let description = IntentDescription(LocalizedStringResource("chooseDescription"))

    @Parameter(title: LocalizedStringResource("widgetType"))
    var widget: AppWidgetEntity?
}

struct AppWidgetEntry: TimelineEntry {
    enum Content {
        case state(GlanceWidgetID, GlanceWidgetState)
        case notChosen
        /// No App here has a widget to choose.
        case noneOffered
        case signedOut
        case placeholder
    }

    let date: Date
    let content: Content
}

struct AppWidgetProvider: AppIntentTimelineProvider {
    /// When iOS is asked to read a widget again. The app also reloads them
    /// when it sees a change, and iOS spreads reloads as it likes.
    static let interval: TimeInterval = 15 * 60

    func placeholder(in context: Context) -> AppWidgetEntry { AppWidgetEntry(date: .now, content: .placeholder) }

    /// With no instance signed in, or no App that has a widget, there is
    /// nothing to choose from.
    private static var unchosen: AppWidgetEntry.Content {
        let instances = Glances.store.instances()
        if instances.isEmpty { return .signedOut }
        return instances.contains { $0.apps.contains { !$0.widgets.isEmpty } } ? .notChosen : .noneOffered
    }

    func snapshot(for configuration: ChooseAppWidget, in context: Context) async -> AppWidgetEntry {
        guard let id = configuration.widget.flatMap({ GlanceWidgetID(string: $0.id) }) else {
            return AppWidgetEntry(date: .now, content: context.isPreview ? .placeholder : Self.unchosen)
        }
        return AppWidgetEntry(date: .now, content: .state(id, Glances.reader.stored(id)))
    }

    func timeline(for configuration: ChooseAppWidget, in context: Context) async -> Timeline<AppWidgetEntry> {
        guard let id = configuration.widget.flatMap({ GlanceWidgetID(string: $0.id) }) else {
            return Timeline(entries: [AppWidgetEntry(date: .now, content: Self.unchosen)], policy: .never)
        }
        let state = await Glances.reader.read(id)
        return Timeline(
            entries: [AppWidgetEntry(date: .now, content: .state(id, state))],
            policy: .after(.now.addingTimeInterval(Self.interval)))
    }
}

struct AppGlanceWidget: Widget {
    /// The app reloads this kind (`GlanceDeviceKit`).
    static let kind = "app.hatch.glance"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: Self.kind, intent: ChooseAppWidget.self, provider: AppWidgetProvider()) {
            AppWidgetView(entry: $0)
        }
        .configurationDisplayName(LocalizedStringResource("widgetName"))
        .description(Glances.oneApp ? LocalizedStringResource("widgetDescriptionOne") : "widgetDescription")
        .supportedFamilies([
            .systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryCircular, .accessoryInline,
        ])
    }
}

struct AppWidgetView: View {
    let entry: AppWidgetEntry
    @Environment(\.widgetFamily) private var widgetFamily
    /// False where iOS takes the background away and draws on black or the
    /// wallpaper: StandBy, CarPlay, the iPad's Lock Screen.
    @Environment(\.showsWidgetContainerBackground) private var showsBackground

    var body: some View {
        content.containerBackground(for: .widget) { GlanceSurface(theme: theme) }
    }

    /// The App's theme on its own surface; without that, the built-in dark
    /// colors, as in the Dynamic Island.
    private func themes(_ theme: GlanceUserTheme?) -> GlanceThemes {
        guard showsBackground else { return GlanceThemes(light: .builtIn(dark: true), dark: .builtIn(dark: true)) }
        return theme?.themes ?? .builtIn
    }

    private var theme: GlanceUserTheme? {
        guard case .state(let id, .document(_, let instance)) = entry.content else { return nil }
        return instance.theme(of: id.appId)
    }

    private var accessory: GlanceAccessoryShape? {
        switch widgetFamily {
        case .accessoryRectangular: return .rectangular
        case .accessoryCircular: return .circular
        case .accessoryInline: return .inline
        default: return nil
        }
    }

    private var family: GlanceFamily {
        switch widgetFamily {
        case .systemMedium: return .medium
        case .systemLarge, .systemExtraLarge: return .large
        default: return .small
        }
    }

    @ViewBuilder
    private var content: some View {
        switch entry.content {
        case .placeholder: WidgetNote(note: nil, accessory: accessory)
        case .notChosen: WidgetNote(note: "noteChoose", accessory: accessory)
        case .noneOffered:
            WidgetNote(note: Glances.oneApp ? "noteNoneOfferedOne" : "noteNoneOffered", accessory: accessory)
        case .signedOut, .state(_, .signedOut): WidgetNote(note: "noteSignedOut", accessory: accessory)
        case .state(_, .gone): WidgetNote(note: "noteGone", accessory: accessory)
        case .state(_, .unavailable): WidgetNote(note: "noteUnavailable", accessory: accessory)
        case .state(let id, .document(let widget, let instance)):
            let open = Glances.route(instance, id.appId)
            if let accessory {
                if let summary = GlanceSummary(widget.document) {
                    GlanceAccessoryView(summary: summary, shape: accessory)
                        .glancePrivate { WidgetNote(note: "noteHidden", accessory: accessory) }
                        .widgetURL(open(widget.document.route ?? ""))
                } else {
                    WidgetNote(note: "noteNothing", accessory: accessory)
                }
            } else {
                GlanceView(
                    document: widget.document, family: family, appId: id.appId, source: .widget(id: id.widgetId),
                    instance: id.origin, themes: themes(theme), routeURL: open
                )
                .glancePrivate { WidgetNote(note: "noteHidden", accessory: nil) }
            }
        }
    }
}

/// What a widget says when it has no document to draw; a tap opens the app.
struct WidgetNote: View {
    let note: LocalizedStringKey?
    let accessory: GlanceAccessoryShape?

    var body: some View {
        switch accessory {
        case .circular: Image(systemName: "square.dashed").accessibilityLabel(Text(verbatim: Glances.appName))
        case .inline: Text(verbatim: Glances.appName)
        case .rectangular: text.font(.footnote).frame(maxWidth: .infinity, alignment: .leading)
        case nil:
            text.font(.footnote).foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private var text: Text { note.map { Text($0) } ?? Text(verbatim: Glances.appName) }
}
