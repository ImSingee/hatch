import Foundation

/// A widget document reduced to what fits a Lock Screen widget: its first
/// icon, its texts and its first progress or gauge, in the order the layout
/// has them. The format has no Lock Screen family: iOS gives those widgets a
/// line, a circle or a small rectangle, draws them in one color and runs no
/// buttons in them, so the device derives them from the widget's own layout.
public struct GlanceSummary: Hashable, Sendable {
    public var icon: String?
    /// Every text that is not empty.
    public var texts: [String]
    /// 0-1, of the first progress bar or gauge.
    public var fraction: Double?
    public var fractionLabel: String?

    /// Nil for a document this interpreter cannot draw, or with nothing to
    /// show (only buttons, say).
    public init?(_ document: GlanceDocument) {
        guard document.isSupported, let layout = document.widgetLayout(for: .small) else { return nil }
        texts = []
        read(layout.node, document)
        if icon == nil, texts.isEmpty, fraction == nil { return nil }
    }

    /// One line: the first two texts, or the progress as a percentage.
    public var line: String {
        if !texts.isEmpty { return texts.prefix(2).joined(separator: " · ") }
        guard let fraction else { return "" }
        return fraction.formatted(.percent.precision(.fractionLength(0)))
    }

    private mutating func read(_ node: GlanceNode, _ document: GlanceDocument) {
        switch node {
        case .text(let text):
            let shown = document.text(of: text).trimmingCharacters(in: .whitespacesAndNewlines)
            if !shown.isEmpty { texts.append(shown) }
        case .image(let image): icon = icon ?? image.icon
        case .stack(let stack): for child in stack.children { read(child, document) }
        case .progress(let progress): measure(document.fraction(of: progress), progress.label)
        case .gauge(let gauge): measure(document.fraction(of: gauge), gauge.label)
        case .spacer, .button, .unknown: break
        }
    }

    private mutating func measure(_ value: Double, _ label: String?) {
        guard fraction == nil else { return }
        fraction = value
        fractionLabel = label
    }
}
