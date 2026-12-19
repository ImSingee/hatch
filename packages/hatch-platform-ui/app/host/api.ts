/**
 * What the screens use of the host, whichever adapter provides it: the
 * native host over `hatch.host.*` (`bridge.ts`), or the dev harness's mock
 * (`../dev/mock-host.tsx`).
 */
import type { JSX } from 'nsh';
import type {
  AppsClosedEvent,
  AppsNavigateEvent,
  AppsOpenRequest,
  AppsOpenResponse,
  HelloResponse,
  HostSession,
  PushOpenedEvent,
  PushSetResponse,
  PushState,
  SessionExpired,
  SessionSignOutResponse,
  WidgetRefreshableEvent,
  WidgetRefreshedEvent,
  WidgetStartedEvent,
  WidgetUnits,
} from './contract';

/** Where an attachment comes from. `camera` only where the host lists the
 * `camera.capture` capability. */
export type PickSource = 'photos' | 'files' | 'camera';

/** A file the user picked, read lazily. `stream` is null for a file over
 * the size the picker reads. */
export type LocalFile = {
  name: string;
  type: string;
  size: number;
  image: boolean;
  /** A photo (the photo library or the camera): the message carries it as
   * an image the model sees, not as a file. */
  photo: boolean;
  stream: (() => ReadableStream<Uint8Array>) | null;
};

/** App sessions the host runs (`apps.*`). */
export interface HostApps {
  /** Runs the App, or finds the session already running it. */
  open(request: AppsOpenRequest): Promise<AppsOpenResponse>;
  /** Shows the session in the `HatchAppSurface` view `viewId`; `null`
   * where the host shows every session itself (no `apps.attach`). */
  attach: ((sessionId: string, viewId: string) => Promise<boolean>) | null;
  /** Ends the session. */
  close(sessionId: string): Promise<void>;
  /** An App session ended. */
  onClosed(listener: (event: AppsClosedEvent) => void): () => void;
  /** An App session asked to open an App (1.2; a host may never send it). */
  onNavigate(listener: (event: AppsNavigateEvent) => void): () => void;
  /** The view a session attaches to (`apps.attach`): the host's
   * `HatchAppSurface` component, or the dev harness's stand-in. */
  Surface: (props: { viewId: string; onLayout: () => void }) => JSX.Element;
}

/** Desk widgets the host runs as App sessions (capability `widgets`). */
export interface HostWidgets {
  /** The card now spans `units`. */
  units(sessionId: string, units: WidgetUnits): void;
  /** Asks the widget to refresh; `refreshed` answers `requestId`. */
  refresh(sessionId: string, requestId: string): void;
  onStarted(listener: (event: WidgetStartedEvent) => void): () => void;
  onRefreshable(listener: (event: WidgetRefreshableEvent) => void): () => void;
  onRefreshed(listener: (event: WidgetRefreshedEvent) => void): () => void;
}

/** This device's push notifications (`push.*`, 1.3). */
export interface HostPush {
  get(): Promise<PushState>;
  /** Turns push on (the system may ask the user first) or off. */
  set(enabled: boolean): Promise<PushSetResponse>;
  /** Shows the system's notification settings; whether they opened. */
  openSettings(): Promise<boolean>;
  /** Push turned on or off, or the system's permission changed. */
  onChanged(listener: (state: PushState) => void): () => void;
  /** The user opened a push. One the host sent before anything listened
   * reaches the first listener. */
  onOpened(listener: (event: PushOpenedEvent) => void): () => void;
}

export interface HostApi {
  /** The host's answer to `hello`. */
  readonly hello: HelloResponse;
  /** The instance and the signed-in user; `null` while signed out. */
  session(): Promise<HostSession>;
  /** The host signed in again, switched or signed out. */
  onSessionChanged(listener: (session: HostSession) => void): () => void;
  /** Tells the host the instance refused the token. */
  sessionExpired(expired: SessionExpired): void;
  /** Opens a link outside the UI. */
  openUrl(url: string): Promise<void>;
  /** The sources the attach button offers. */
  sources(): PickSource[];
  /** Lets the user pick files; `[]` when they cancel. */
  pick(source: PickSource): Promise<LocalFile[]>;
  /** App sessions; `null` where the host runs no Apps (no `apps.open`,
   * `apps.close`). */
  readonly apps: HostApps | null;
  /** Desk widgets; `null` where the host runs none (no `widgets`, or no
   * `apps.attach` to show them in). */
  readonly widgets: HostWidgets | null;
  /** Push notifications; `null` where the host takes none (no `push`). */
  readonly push: HostPush | null;
  /** Signs out (1.4): the host ends every App session and sends
   * `session.changed` with `null`. Whether it signed out, or why it could
   * not; `null` where the host offers no sign-out here (no
   * `session.signOut`). */
  readonly signOut: (() => Promise<SessionSignOutResponse>) | null;
  /** Tells the host the user's theme changed on the instance (1.4);
   * `null` where the host applies no theme of the user's (no `theme`). */
  readonly themeChanged: (() => void) | null;
  /** Hands the host the user's language (1.4); `null` without
   * `language`. */
  readonly languageChanged: ((language: string | null) => void) | null;
  /** Shows the host's open source notices (1.4); whether they opened.
   * `null` without `licenses`. */
  readonly showLicenses: (() => Promise<boolean>) | null;
}
