import Foundation
import HatchGlance

/// `ListAppGlanceWidgets`' answer.
public struct GlanceWidgetPage: Decodable, Sendable {
    public struct Widget: Decodable, Sendable {
        public let widgetId: String
        public let document: GlanceDocument
        public let updatedAt: String

        public var stored: GlanceStoredWidget { GlanceStoredWidget(document: document, updatedAt: updatedAt) }
    }

    public let widgets: [Widget]
    public let nextCursor: String?

    private enum CodingKeys: CodingKey { case widgets, nextCursor }

    public init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        // The JSON codec leaves an empty list out.
        widgets = try fields.decodeIfPresent([Widget].self, forKey: .widgets) ?? []
        nextCursor = try fields.decodeIfPresent(String.self, forKey: .nextCursor)
    }
}

/// What a placement draws.
public enum GlanceWidgetState: Equatable, Sendable {
    case document(GlanceStoredWidget, GlanceInstance)
    /// Signed out, never signed in, or a build that shares nothing with
    /// its extension.
    case signedOut
    /// The App no longer has this widget: removed, its grant revoked, or
    /// the App archived.
    case gone
    /// Not read yet, and the instance does not answer.
    case unavailable
}

/// How the widget extension reads a widget: from the instance, with what the
/// app shared, and from the last copy when the instance does not answer.
public struct GlanceReader: Sendable {
    /// Sends a request; the answer's status and body.
    public typealias Send = @Sendable (URLRequest) async throws -> (status: Int, body: Data)

    /// Widgets asked for at once: a document is up to 16 KiB, and the
    /// extension's memory is small.
    static let page = 20
    static let timeout: TimeInterval = 15

    let store: GlanceStore
    let send: Send

    public init(store: GlanceStore, send: @escaping Send) {
        self.store = store
        self.send = send
    }

    /// The widget as last read, without the network.
    public func stored(_ id: GlanceWidgetID) -> GlanceWidgetState {
        guard let instance = store.instance(id.origin) else { return .signedOut }
        guard let widget = store.widget(id) else { return .unavailable }
        return .document(widget, instance)
    }

    /// The widget as the instance has it now, kept for the next time.
    public func read(_ id: GlanceWidgetID) async -> GlanceWidgetState {
        guard let instance = store.instance(id.origin) else { return .signedOut }
        let before = store.widget(id)
        let answer = await fetch(id, token: instance.token)
        // The session may have ended, or another one begun, meanwhile: what
        // was read with this one is not kept or drawn, and removes nothing.
        guard let now = store.instance(id.origin), now.token == instance.token else { return stored(id) }
        switch answer {
        case .found(let widget):
            // The app read it meanwhile and found it gone: this is older.
            guard now.lists(id) || !instance.lists(id) else { return .gone }
            return .document(store.keep(widget, for: id, since: before), now)
        case .none:
            // The app read it meanwhile and found it there: this is older.
            guard !now.lists(id) || instance.lists(id) else { return stored(id) }
            // So it is when a copy was kept meanwhile.
            if let kept = store.widget(id), kept != before { return stored(id) }
            store.removeWidget(id)
            return .gone
        case .refused:
            // The app removes the instance when it next runs; until then
            // nothing it kept is shown.
            store.removeWidget(id)
            return .signedOut
        case .noAnswer:
            return stored(id)
        }
    }

    private enum Answer { case found(GlanceStoredWidget), none, refused, noAnswer }

    private func fetch(_ id: GlanceWidgetID, token: String) async -> Answer {
        guard
            let url = URL(string: "\(id.origin)/api/rpc/hatch.platform.v1.AppService/ListAppGlanceWidgets")
        else { return .noAnswer }
        var cursor: String?
        repeat {
            var body: [String: Any] = ["id": id.appId, "limit": Self.page]
            if let cursor { body["cursor"] = cursor }
            var request = URLRequest(url: url, timeoutInterval: Self.timeout)
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "content-type")
            request.setValue("1", forHTTPHeaderField: "connect-protocol-version")
            request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
            request.httpBody = try? JSONSerialization.data(withJSONObject: body)
            guard let answer = try? await send(request) else { return .noAnswer }
            // The instance's own answers: a proxy before it gives both too.
            if answer.status == 401, Self.code(answer.body) == "unauthenticated" { return .refused }
            // The App is gone.
            if answer.status == 404, Self.code(answer.body) == "not_found" { return .none }
            guard answer.status == 200, let page = try? JSONDecoder().decode(GlanceWidgetPage.self, from: answer.body)
            else { return .noAnswer }
            if let widget = page.widgets.first(where: { $0.widgetId == id.widgetId }) { return .found(widget.stored) }
            // A cursor that does not move would ask forever.
            guard page.nextCursor != cursor else { return .none }
            cursor = page.nextCursor
        } while cursor != nil
        return .none
    }

    /// The Connect error code of a refusal.
    private static func code(_ body: Data) -> String? {
        (try? JSONSerialization.jsonObject(with: body) as? [String: Any])?["code"] as? String
    }
}
