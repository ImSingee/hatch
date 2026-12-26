#if canImport(SwiftUI)
    import Foundation
    import HatchGlance
    import SwiftUI
    #if canImport(WidgetKit)
        import WidgetKit
    #endif

    /// Draws a glance document where `family` is shown, with the fallbacks of
    /// `GlanceDocument.drawnLayout(for:)`, in the theme of the color scheme
    /// it is drawn in. A tap outside the buttons opens the document's route
    /// (`""`, the App's home, when it names none) through `routeURL` (nil: no
    /// link); a button runs `GlanceActionIntent` for `appId` and `source`, on
    /// `instance` (the Hatch instance's origin, where the host knows it).
    ///
    /// A widget extension still gives the widget its background
    /// (`containerBackground(_:for:)`); the format has none.
    public struct GlanceView: View {
        let document: GlanceDocument
        let family: GlanceFamily
        let appId: String
        let source: GlanceTapSource
        let instance: String?
        let themes: GlanceThemes
        let routeURL: (String) -> URL?
        @Environment(\.colorScheme) private var colorScheme

        public init(
            document: GlanceDocument, family: GlanceFamily, appId: String, source: GlanceTapSource,
            instance: String? = nil, themes: GlanceThemes = .builtIn, routeURL: @escaping (String) -> URL? = { _ in nil }
        ) {
            self.document = document
            self.family = family
            self.appId = appId
            self.source = source
            self.instance = instance
            self.themes = themes
            self.routeURL = routeURL
        }

        public var body: some View {
            let context = GlanceContext(
                document: document, theme: themes.theme(dark: colorScheme == .dark), appId: appId, source: source,
                instance: instance)
            let url = routeURL(document.route ?? "")
            Group {
                if document.isSupported, let drawn = document.drawnLayout(for: family) {
                    switch drawn.family {
                    case .small, .medium, .large:
                        // A widget has a fixed size: the layout fills it.
                        GlanceNodeView(node: drawn.node, context: context)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    case .lock, .expanded:
                        // The lock screen and the open island take their
                        // height from the layout: fill the width only.
                        GlanceNodeView(node: drawn.node, context: context)
                            .frame(maxWidth: .infinity, alignment: .topLeading)
                    case .compactLeading, .compactTrailing, .minimal:
                        GlanceNodeView(node: drawn.node, context: context)
                    }
                }
            }
            .glanceLink(url)
        }
    }

    extension View {
        @ViewBuilder
        func glanceLink(_ url: URL?) -> some View {
            #if canImport(WidgetKit) && !os(tvOS)
                if let url { widgetURL(url) } else { self }
            #else
                self
            #endif
        }
    }

    /// What every node of one drawing shares.
    struct GlanceContext {
        let document: GlanceDocument
        let theme: GlanceTheme
        let appId: String
        let source: GlanceTapSource
        let instance: String?

        func color(_ name: GlanceColor) -> Color { theme.color(name).color }
    }

    extension GlanceRGBA {
        var color: Color { Color(.sRGB, red: red, green: green, blue: blue, opacity: alpha) }
    }

    /// One node and, for a stack, its children.
    struct GlanceNodeView: View {
        let node: GlanceNode
        let context: GlanceContext

        var body: some View {
            switch node {
            case .text(let text): GlanceTextView(node: text, context: context)
            case .image(let image):
                GlanceIconView(icon: image.icon, size: image.resolvedSize.points)
                    .foregroundStyle(context.color(image.resolvedColor))
            case .stack(let stack): GlanceStackView(node: stack, context: context)
            case .spacer(let spacer):
                if let size = spacer.size {
                    Color.clear.frame(width: size.points, height: size.points)
                } else {
                    Spacer(minLength: 0)
                }
            case .progress(let progress): GlanceProgressView(node: progress, context: context)
            case .gauge(let gauge): GlanceGaugeView(node: gauge, context: context)
            case .button(let button): GlanceButtonView(node: button, context: context)
            case .unknown: EmptyView()
            }
        }
    }

    struct GlanceStackView: View {
        let node: GlanceStack
        let context: GlanceContext

        var body: some View {
            let spacing = node.resolvedSpacing.points
            let align = node.resolvedAlign
            Group {
                switch node.axis {
                case .h:
                    HStack(alignment: align.vertical, spacing: spacing) { children }
                case .v:
                    VStack(alignment: align.horizontal, spacing: spacing) { children }
                case .z:
                    ZStack(alignment: align.both) { children }
                }
            }
            .padding(node.resolvedPadding.points)
        }

        private var children: some View {
            ForEach(Array(node.children.enumerated()), id: \.offset) { _, child in
                GlanceNodeView(node: child, context: context)
            }
        }
    }

    extension GlanceAlign {
        var vertical: VerticalAlignment {
            switch self {
            case .start: return .top
            case .center: return .center
            case .end: return .bottom
            }
        }

        var horizontal: HorizontalAlignment {
            switch self {
            case .start: return .leading
            case .center: return .center
            case .end: return .trailing
            }
        }

        var both: Alignment {
            switch self {
            case .start: return .topLeading
            case .center: return .center
            case .end: return .bottomTrailing
            }
        }

        var text: TextAlignment {
            switch self {
            case .start: return .leading
            case .center: return .center
            case .end: return .trailing
            }
        }
    }

    extension GlanceTextStyle {
        var font: Font.TextStyle {
            switch self {
            case .caption: return .caption
            case .footnote: return .footnote
            case .body: return .body
            case .headline: return .headline
            case .title: return .title2
            case .largeTitle: return .largeTitle
            }
        }
    }

    extension GlanceWeight {
        var font: Font.Weight {
            switch self {
            case .regular: return .regular
            case .medium: return .medium
            case .semibold: return .semibold
            case .bold: return .bold
            }
        }
    }

    struct GlanceTextView: View {
        let node: GlanceText
        let context: GlanceContext

        var body: some View {
            let text = Text(context.document.text(of: node))
                .font(.system(node.resolvedStyle.font, weight: node.resolvedWeight.font))
            let styled = (node.monospacedDigits == true ? text.monospacedDigit() : text)
                .foregroundColor(context.color(node.resolvedColor))
                .lineLimit(node.resolvedLines)
                .multilineTextAlignment(node.resolvedAlign.text)
            // An explicit alignment places the text across its container's
            // width; without one the text keeps its own width.
            if let align = node.align {
                styled.frame(maxWidth: .infinity, alignment: Alignment(horizontal: align.horizontal, vertical: .center))
            } else {
                styled
            }
        }
    }

    /// A glance icon: its outline on a 24-point grid, stroked 2 points at 24
    /// (scaled with the size) with round caps and joins, in the foreground
    /// style.
    struct GlanceIconView: View {
        let commands: [GlancePathCommand]
        let size: Double

        init(icon: String, size: Double) {
            commands = GlancePath.icon(icon) ?? []
            self.size = size
        }

        var body: some View {
            GlanceIconShape(commands: commands)
                .stroke(.foreground, style: StrokeStyle(lineWidth: 2 * size / 24, lineCap: .round, lineJoin: .round))
                .frame(width: size, height: size)
        }
    }

    /// Path commands on a 24-point grid, scaled into the shape's square.
    public struct GlanceIconShape: Shape {
        public let commands: [GlancePathCommand]

        public init(commands: [GlancePathCommand]) { self.commands = commands }

        public func path(in rect: CGRect) -> Path {
            let scale = min(rect.width, rect.height) / 24
            let originX = rect.midX - 12 * scale
            let originY = rect.midY - 12 * scale
            func point(_ p: GlancePoint) -> CGPoint { CGPoint(x: originX + p.x * scale, y: originY + p.y * scale) }
            var path = Path()
            for command in commands {
                switch command {
                case .move(let p): path.move(to: point(p))
                case .line(let p): path.addLine(to: point(p))
                case .cubic(let c1, let c2, let to):
                    path.addCurve(to: point(to), control1: point(c1), control2: point(c2))
                case .close: path.closeSubpath()
                }
            }
            return path
        }
    }

    struct GlanceProgressView: View {
        let node: GlanceProgress
        let context: GlanceContext

        var body: some View {
            VStack(alignment: .leading, spacing: 2) {
                if let label = node.label {
                    Text(label).font(.caption).foregroundColor(context.color(.muted)).lineLimit(1)
                }
                ProgressView(value: context.document.fraction(of: node))
                    .progressViewStyle(GlanceBarStyle(color: context.color(node.resolvedColor)))
            }
        }
    }

    /// A linear bar drawn in SwiftUI shapes: the same in a widget, a Live
    /// Activity and an `ImageRenderer` (where the system's linear style is an
    /// AppKit placeholder on macOS).
    struct GlanceBarStyle: ProgressViewStyle {
        let color: Color

        func makeBody(configuration: Configuration) -> some View {
            let fraction = min(max(configuration.fractionCompleted ?? 0, 0), 1)
            Capsule()
                .fill(color.opacity(0.2))
                .overlay(alignment: .leading) {
                    GeometryReader { proxy in
                        Capsule().fill(color).frame(width: proxy.size.width * fraction)
                    }
                }
                .frame(height: 4)
                .frame(maxWidth: .infinity)
                .accessibilityElement()
                .accessibilityValue(Text(fraction, format: .percent.precision(.fractionLength(0))))
        }
    }

    struct GlanceGaugeView: View {
        let node: GlanceGauge
        let context: GlanceContext

        var body: some View {
            let fraction = context.document.fraction(of: node)
            Gauge(value: fraction, in: 0...1) {
                EmptyView()
            } currentValueLabel: {
                if let label = node.label { Text(label) }
            }
            .gaugeStyle(GlanceRingStyle(color: context.color(node.resolvedColor), label: context.color(.foreground)))
        }
    }

    /// A ring that fits the slot it is given, up to 44 points (44 when the
    /// slot leaves the size open), with the current-value label inside. The
    /// system's circular styles have a fixed size the Dynamic Island's
    /// compact and minimal slots cannot hold.
    struct GlanceRingStyle: GaugeStyle {
        static let idealSize: Double = 44
        let color: Color
        let label: Color

        func makeBody(configuration: Configuration) -> some View {
            GeometryReader { proxy in
                let side = min(proxy.size.width, proxy.size.height)
                let line = max(2, side * 0.12)
                ZStack {
                    Circle().stroke(color.opacity(0.25), lineWidth: line)
                    Circle()
                        .trim(from: 0, to: configuration.value)
                        .stroke(color, style: StrokeStyle(lineWidth: line, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                    configuration.currentValueLabel
                        .font(.system(size: max(6, side * 0.3), weight: .semibold))
                        .foregroundColor(label)
                        .minimumScaleFactor(0.5)
                        .lineLimit(1)
                        .padding(line * 1.5)
                }
                .padding(line / 2)
                .frame(width: side, height: side)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .frame(
                minWidth: 0, idealWidth: Self.idealSize, maxWidth: Self.idealSize, minHeight: 0,
                idealHeight: Self.idealSize, maxHeight: Self.idealSize)
            .aspectRatio(1, contentMode: .fit)
        }
    }

    struct GlanceButtonView: View {
        let node: GlanceButton
        let context: GlanceContext
        #if canImport(WidgetKit)
            @Environment(\.widgetRenderingMode) private var renderingMode
        #endif

        var body: some View {
            #if canImport(AppIntents)
                // Widgets and Live Activities run intents from iOS 17.
                if #available(iOS 17.0, macOS 14.0, *) {
                    Button(
                        intent: GlanceActionIntent(
                            appId: context.appId, actionId: node.action, source: context.source,
                            instance: context.instance)
                    ) { label }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    // The capsule is filled with the color, opaque: its label is
                    // white or black, whichever reads at 4.5:1 or better on it.
                    .tint(fill.color.opacity(keepsColors ? 1 : 0.25))
                    .foregroundStyle(keepsColors ? fill.label.color : .white)
                    // Whatever of the label fits, VoiceOver reads all of it.
                    .accessibilityLabel(Text(node.label))
                } else {
                    label
                }
            #else
                label
            #endif
        }

        /// False where iOS keeps only the opacity of what is drawn (the
        /// Tinted and Clear Home Screens): a label on an opaque capsule
        /// would be one blob with it.
        private var keepsColors: Bool {
            #if canImport(WidgetKit)
                renderingMode == .fullColor
            #else
                true
            #endif
        }

        private var fill: GlanceRGBA {
            var color = context.theme.color(node.resolvedColor)
            color.alpha = 1
            return color
        }

        /// A long label wraps to a second line and then shrinks a little
        /// before it is cut, so a narrow widget still names the action.
        private var label: some View {
            HStack(spacing: 4) {
                if let icon = node.icon { GlanceIconView(icon: icon, size: GlanceIconSize.sm.points) }
                Text(node.label)
                    .font(.footnote.weight(.semibold))
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
                    .multilineTextAlignment(.center)
            }
        }
    }
#endif
