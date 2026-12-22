/**
 * `@hatch/ui/surfaces`: how the build-generated entry of an App with native
 * widgets registers them (`app/__hatch_widgets.tsx`) and starts the surface
 * a host asks for (`app/__hatch_entry.tsx`), and how a stand-in host (a dev
 * harness) applies the theme a shell would send (`applyHostTheme`), and how
 * a shell UI that splits its surface gives each part its pane
 * (`PaneLayout`), and how it draws Markdown outside a card
 * (`MarkdownDocument`). Not for App source.
 */
export { applyHostTheme, registerWidgets, startSurfaces } from './core/mount';
export type { WidgetSurfaceHost } from './core/mount';
export { windowCorner, windowSides } from './core/corner';
export { PaneLayout } from './core/pane';
export type { PaneLayoutProps } from './core/pane';
export { MarkdownDocument } from './card/card';
export { splitAtFold } from './core/fold';
export type { PaneFold, PaneSplit } from './core/fold';
