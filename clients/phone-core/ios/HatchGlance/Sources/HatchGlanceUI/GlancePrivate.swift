#if canImport(SwiftUI)
    import SwiftUI

    extension View {
        /// Shows `note` in place of a widget's content where the user hides
        /// that on a locked device. Marked private alone, only its text is
        /// covered: a bar, an icon, a color and what VoiceOver reads would
        /// still tell the value.
        public func glancePrivate<Note: View>(@ViewBuilder note: () -> Note) -> some View {
            modifier(GlancePrivate(note: note()))
        }
    }

    struct GlancePrivate<Note: View>: ViewModifier {
        let note: Note
        @Environment(\.redactionReasons) private var redactionReasons

        func body(content: Content) -> some View {
            if redactionReasons.contains(.privacy) { note } else { content.privacySensitive() }
        }
    }
#endif
