/**
 * What the host and the document in an App's frame say to each other. A
 * document gets one link when it has loaded; each kind of App has its own
 * (`player.ts`, `page.ts`, `widget.ts`).
 */
import type {
  ThemeIdentity,
  WidgetUnits,
} from '../../../../sdk-internal/app/src/native-surface';

/** The theme a native App draws. */
export type SurfaceTheme = { accent: string } & ThemeIdentity;

/** Host to App. A link leaves out what its kind of App has no use for. */
export type AppLink = {
  /** Where the App is now, for one whose moves may go unreported; `null`
   * when it cannot be read. */
  route?(): string | null;
  navigate?(route: string): void;
  theme?(theme: SurfaceTheme): void;
  visible?(visible: boolean): void;
  /** Whether the App may ask to open another App (`AppReports.open`). */
  mayOpen?(allowed: boolean): void;
  units?(units: WidgetUnits): void;
  refresh?(requestId: string): void;
  close(): void;
};

/** App to host. */
export type AppReports = {
  route(route: string): void;
  title(title: string | null): void;
  /** The App asked to open the App `slug`. */
  open(slug: string, route: string): void;
  started(): void;
  /** It could not start, or runs no more. */
  ended(message: string): void;
  refreshable(supported: boolean): void;
  refreshed(requestId: string, ok: boolean): void;
};
