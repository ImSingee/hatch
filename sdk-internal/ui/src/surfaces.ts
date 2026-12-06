/**
 * `@hatch/ui/surfaces`: how the build-generated entry of an App with native
 * widgets registers them (`app/__hatch_widgets.tsx`) and starts the surface
 * a host asks for (`app/__hatch_entry.tsx`). Not for App source.
 */
export { registerWidgets, startSurfaces } from './core/mount';
export type { WidgetSurfaceHost } from './core/mount';
