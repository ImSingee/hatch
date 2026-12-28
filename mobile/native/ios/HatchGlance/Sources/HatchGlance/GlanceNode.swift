import Foundation

/// One node of a glance layout.
///
/// Decoding never throws for what the platform may add later: a node type
/// this interpreter does not know, or a node missing a field it needs (an
/// image whose icon it does not carry, a button without an action), becomes
/// `.unknown`, which draws nothing; unknown fields are ignored; a field of
/// an unknown value or the wrong type is absent, so the node's default
/// applies. ActivityKit decodes a Live Activity's state itself, so a throw
/// there would leave the activity blank.
public indirect enum GlanceNode: Codable, Hashable, Sendable {
    case text(GlanceText)
    case image(GlanceImage)
    case stack(GlanceStack)
    case spacer(GlanceSpacer)
    case progress(GlanceProgress)
    case gauge(GlanceGauge)
    case button(GlanceButton)
    /// A node this interpreter skips; `type` is what the document said.
    case unknown(type: String)

    public init(from decoder: Decoder) throws {
        guard let fields = try? decoder.container(keyedBy: GlanceKey.self) else {
            self = .unknown(type: "")
            return
        }
        let type: String = fields.lenient("type") ?? ""
        switch type {
        case "text":
            self = .text(
                GlanceText(
                    text: fields.lenient("text"), bind: fields.lenient("bind"), style: fields.lenient("style"),
                    weight: fields.lenient("weight"), color: fields.lenient("color"), lines: fields.integer("lines"),
                    align: fields.lenient("align"), monospacedDigits: fields.lenient("monospacedDigits")))
        case "image":
            guard let icon: String = fields.lenient("icon"), GlanceIcons.paths[icon] != nil else {
                self = .unknown(type: type)
                return
            }
            self = .image(GlanceImage(icon: icon, size: fields.lenient("size"), color: fields.lenient("color")))
        case "stack":
            guard let axis: GlanceAxis = fields.lenient("axis") else {
                self = .unknown(type: type)
                return
            }
            self = .stack(
                GlanceStack(
                    axis: axis, spacing: fields.lenient("spacing"), align: fields.lenient("align"),
                    padding: fields.lenient("padding"), children: fields.nodes("children")))
        case "spacer":
            self = .spacer(GlanceSpacer(size: fields.lenient("size")))
        case "progress":
            self = .progress(
                GlanceProgress(
                    value: fields.lenient("value"), bind: fields.lenient("bind"), label: fields.lenient("label"),
                    color: fields.lenient("color")))
        case "gauge":
            self = .gauge(
                GlanceGauge(
                    value: fields.lenient("value"), bind: fields.lenient("bind"), min: fields.lenient("min"),
                    max: fields.lenient("max"), label: fields.lenient("label"), color: fields.lenient("color")))
        case "button":
            guard let label: String = fields.lenient("label"), let action: String = fields.lenient("action") else {
                self = .unknown(type: type)
                return
            }
            let icon: String? = fields.lenient("icon")
            self = .button(
                GlanceButton(
                    label: label, action: action, icon: icon.flatMap { GlanceIcons.paths[$0] != nil ? $0 : nil },
                    color: fields.lenient("color")))
        default:
            self = .unknown(type: type)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var out = encoder.container(keyedBy: GlanceKey.self)
        switch self {
        case .text(let node):
            try out.encode("text", forKey: "type")
            try out.encodeIfPresent(node.text, forKey: "text")
            try out.encodeIfPresent(node.bind, forKey: "bind")
            try out.encodeIfPresent(node.style, forKey: "style")
            try out.encodeIfPresent(node.weight, forKey: "weight")
            try out.encodeIfPresent(node.color, forKey: "color")
            try out.encodeIfPresent(node.lines, forKey: "lines")
            try out.encodeIfPresent(node.align, forKey: "align")
            try out.encodeIfPresent(node.monospacedDigits, forKey: "monospacedDigits")
        case .image(let node):
            try out.encode("image", forKey: "type")
            try out.encode(node.icon, forKey: "icon")
            try out.encodeIfPresent(node.size, forKey: "size")
            try out.encodeIfPresent(node.color, forKey: "color")
        case .stack(let node):
            try out.encode("stack", forKey: "type")
            try out.encode(node.axis, forKey: "axis")
            try out.encodeIfPresent(node.spacing, forKey: "spacing")
            try out.encodeIfPresent(node.align, forKey: "align")
            try out.encodeIfPresent(node.padding, forKey: "padding")
            try out.encode(node.children, forKey: "children")
        case .spacer(let node):
            try out.encode("spacer", forKey: "type")
            try out.encodeIfPresent(node.size, forKey: "size")
        case .progress(let node):
            try out.encode("progress", forKey: "type")
            try out.encodeIfPresent(node.value, forKey: "value")
            try out.encodeIfPresent(node.bind, forKey: "bind")
            try out.encodeIfPresent(node.label, forKey: "label")
            try out.encodeIfPresent(node.color, forKey: "color")
        case .gauge(let node):
            try out.encode("gauge", forKey: "type")
            try out.encodeIfPresent(node.value, forKey: "value")
            try out.encodeIfPresent(node.bind, forKey: "bind")
            try out.encodeIfPresent(node.min, forKey: "min")
            try out.encodeIfPresent(node.max, forKey: "max")
            try out.encodeIfPresent(node.label, forKey: "label")
            try out.encodeIfPresent(node.color, forKey: "color")
        case .button(let node):
            try out.encode("button", forKey: "type")
            try out.encode(node.label, forKey: "label")
            try out.encode(node.action, forKey: "action")
            try out.encodeIfPresent(node.icon, forKey: "icon")
            try out.encodeIfPresent(node.color, forKey: "color")
        case .unknown(let type):
            try out.encode(type, forKey: "type")
        }
    }
}

/// Text: `text` and/or `bind`; defaults `body`, `regular`, `foreground`, 2
/// lines, `start`.
public struct GlanceText: Hashable, Sendable {
    public var text: String?
    public var bind: String?
    public var style: GlanceTextStyle?
    public var weight: GlanceWeight?
    public var color: GlanceColor?
    public var lines: Int?
    public var align: GlanceAlign?
    public var monospacedDigits: Bool?

    public init(
        text: String? = nil, bind: String? = nil, style: GlanceTextStyle? = nil, weight: GlanceWeight? = nil,
        color: GlanceColor? = nil, lines: Int? = nil, align: GlanceAlign? = nil, monospacedDigits: Bool? = nil
    ) {
        self.text = text
        self.bind = bind
        self.style = style
        self.weight = weight
        self.color = color
        self.lines = lines
        self.align = align
        self.monospacedDigits = monospacedDigits
    }

    public var resolvedStyle: GlanceTextStyle { style ?? .body }
    public var resolvedWeight: GlanceWeight { weight ?? .regular }
    public var resolvedColor: GlanceColor { color ?? .foreground }
    /// 1-4, default 2.
    public var resolvedLines: Int { min(max(lines ?? 2, 1), 4) }
    public var resolvedAlign: GlanceAlign { align ?? .start }
}

/// An icon (one of `GlanceIcons.paths`); defaults `md`, `foreground`.
public struct GlanceImage: Hashable, Sendable {
    public var icon: String
    public var size: GlanceIconSize?
    public var color: GlanceColor?

    public init(icon: String, size: GlanceIconSize? = nil, color: GlanceColor? = nil) {
        self.icon = icon
        self.size = size
        self.color = color
    }

    public var resolvedSize: GlanceIconSize { size ?? .md }
    public var resolvedColor: GlanceColor { color ?? .foreground }
}

/// A row, column or layers; defaults spacing `sm`, no padding, `start`
/// (`center` for `z`).
public struct GlanceStack: Hashable, Sendable {
    public var axis: GlanceAxis
    public var spacing: GlanceSpace?
    public var align: GlanceAlign?
    public var padding: GlanceSpace?
    public var children: [GlanceNode]

    public init(
        axis: GlanceAxis, spacing: GlanceSpace? = nil, align: GlanceAlign? = nil, padding: GlanceSpace? = nil,
        children: [GlanceNode] = []
    ) {
        self.axis = axis
        self.spacing = spacing
        self.align = align
        self.padding = padding
        self.children = children
    }

    public var resolvedSpacing: GlanceSpace { spacing ?? .sm }
    public var resolvedAlign: GlanceAlign { align ?? (axis == .z ? .center : .start) }
    public var resolvedPadding: GlanceSpace { padding ?? .none }
}

/// A fixed gap of `size`, or else the free space.
public struct GlanceSpacer: Hashable, Sendable {
    public var size: GlanceSpace?

    public init(size: GlanceSpace? = nil) { self.size = size }
}

/// A bar of `value` (0-1) and/or `bind`; default color `primary`.
public struct GlanceProgress: Hashable, Sendable {
    public var value: Double?
    public var bind: String?
    public var label: String?
    public var color: GlanceColor?

    public init(value: Double? = nil, bind: String? = nil, label: String? = nil, color: GlanceColor? = nil) {
        self.value = value
        self.bind = bind
        self.label = label
        self.color = color
    }

    public var resolvedColor: GlanceColor { color ?? .primary }
}

/// A ring of `value` and/or `bind` between `min` (0) and `max` (1); default
/// color `primary`.
public struct GlanceGauge: Hashable, Sendable {
    public var value: Double?
    public var bind: String?
    public var min: Double?
    public var max: Double?
    public var label: String?
    public var color: GlanceColor?

    public init(
        value: Double? = nil, bind: String? = nil, min: Double? = nil, max: Double? = nil, label: String? = nil,
        color: GlanceColor? = nil
    ) {
        self.value = value
        self.bind = bind
        self.min = min
        self.max = max
        self.label = label
        self.color = color
    }

    public var resolvedMin: Double { min ?? 0 }
    public var resolvedMax: Double { max ?? 1 }
    public var resolvedColor: GlanceColor { color ?? .primary }
}

/// A tap that runs the App's `action` on the device; default color
/// `primary`.
public struct GlanceButton: Hashable, Sendable {
    public var label: String
    public var action: String
    public var icon: String?
    public var color: GlanceColor?

    public init(label: String, action: String, icon: String? = nil, color: GlanceColor? = nil) {
        self.label = label
        self.action = action
        self.icon = icon
        self.color = color
    }

    public var resolvedColor: GlanceColor { color ?? .primary }
}

// MARK: - Lenient decoding

/// Any JSON object key.
struct GlanceKey: CodingKey, ExpressibleByStringLiteral {
    let stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init(stringLiteral value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { nil }
}

extension KeyedDecodingContainer where K == GlanceKey {
    /// The field, or nil when it is absent, null, of the wrong type or an
    /// unknown value.
    func lenient<T: Decodable>(_ key: String) -> T? {
        (try? decodeIfPresent(T.self, forKey: GlanceKey(key))) ?? nil
    }

    /// An integer field; a whole number written with a fraction counts.
    func integer(_ key: String) -> Int? {
        if let value: Int = lenient(key) { return value }
        return (lenient(key) as Double?).flatMap { Int(exactly: $0) }
    }

    /// A list of nodes, element by element: an element that is not a node
    /// becomes `.unknown` instead of failing the list.
    func nodes(_ key: String) -> [GlanceNode] {
        (lenient(key) as [GlanceNode]?) ?? []
    }

    /// An object of `Value`s, keeping the entries that decode.
    func lenientMap<Value: Decodable>(_ key: String) -> [String: Value] {
        guard let object = try? nestedContainer(keyedBy: GlanceKey.self, forKey: GlanceKey(key)) else { return [:] }
        var out: [String: Value] = [:]
        for entry in object.allKeys {
            if let value = try? object.decode(Value.self, forKey: entry) { out[entry.stringValue] = value }
        }
        return out
    }
}
