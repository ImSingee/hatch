#if canImport(SwiftUI)
    import HatchGlance
    import SwiftUI

    /// The Lock Screen's widget shapes.
    public enum GlanceAccessoryShape: Hashable, Sendable {
        case rectangular, circular, inline
    }

    /// A widget's `GlanceSummary` on the Lock Screen. iOS draws these in one
    /// color, so they take the environment's foreground and no theme.
    public struct GlanceAccessoryView: View {
        let summary: GlanceSummary
        let shape: GlanceAccessoryShape

        public init(summary: GlanceSummary, shape: GlanceAccessoryShape) {
            self.summary = summary
            self.shape = shape
        }

        public var body: some View {
            switch shape {
            // One line of text is all an inline widget draws.
            case .inline: Text(summary.line)
            case .circular: circle
            case .rectangular: rectangle
            }
        }

        @ViewBuilder
        private var circle: some View {
            if let fraction = summary.fraction {
                Gauge(value: fraction) {
                    EmptyView()
                } currentValueLabel: {
                    if let icon = summary.icon {
                        GlanceIconView(icon: icon, size: 18)
                    } else {
                        Text(summary.fractionLabel ?? fraction.formatted(.percent.precision(.fractionLength(0))))
                    }
                }
                .gaugeStyle(.accessoryCircularCapacity)
                .accessibilityLabel(Text(summary.fractionLabel ?? summary.line))
            } else {
                VStack(spacing: 1) {
                    if let icon = summary.icon { GlanceIconView(icon: icon, size: 18) }
                    if let text = summary.texts.first {
                        Text(text).font(.system(size: 12, weight: .semibold)).minimumScaleFactor(0.6).lineLimit(1)
                    }
                }
                .padding(4)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(summary.line))
            }
        }

        private var rectangle: some View {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    if let icon = summary.icon { GlanceIconView(icon: icon, size: GlanceIconSize.sm.points) }
                    if let title = summary.texts.first { Text(title).font(.headline).lineLimit(1) }
                }
                if summary.texts.count > 1 { Text(summary.texts[1]).font(.footnote).lineLimit(1) }
                if let fraction = summary.fraction {
                    ProgressView(value: fraction).progressViewStyle(GlanceBarStyle(color: .primary))
                        .padding(.top, 2)
                } else if summary.texts.count > 2 {
                    Text(summary.texts[2]).font(.footnote).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        }
    }
#endif
