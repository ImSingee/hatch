/**
 * What the screens use of the host, whichever adapter provides it: the
 * native host over `hatch.host.*` (`bridge.ts`), or the dev harness's mock
 * (`../dev/mock-host.ts`).
 */
import type {
  AppsClosedEvent,
  AppsOpenRequest,
  AppsOpenResponse,
  HelloResponse,
  HostSession,
  PushOpenedEvent,
  PushSetResponse,
  PushState,
  SessionExpired,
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
  /** Push notifications; `null` where the host takes none (no `push`). */
  readonly push: HostPush | null;
}
