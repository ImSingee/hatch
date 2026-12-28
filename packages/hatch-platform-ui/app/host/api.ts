/**
 * What the screens use of the host, whichever adapter provides it: the
 * native host over `hatch.host.*` (`bridge.ts`), or the dev harness's mock
 * (`../dev/mock-host.tsx`).
 */
import type { JSX } from 'nsh';
import type {
  AnnouncementsChangedEvent,
  AppsClosedEvent,
  AppsNavigateEvent,
  AppsOpenRequest,
  AppsOpenResponse,
  AppsRouteEvent,
  ChatText,
  ActionsPinRequest,
  ConsentsWithdrawRequest,
  HelloResponse,
  HostAppAction,
  HostConsent,
  HostServer,
  HostSession,
  InstancesAddResponse,
  InstancesListResponse,
  InstancesSelectResponse,
  CommandEvent,
  LinkOpenEvent,
  MenuBarOpenAtLoginResponse,
  MenuBarState,
  PushOpenedEvent,
  PushSetResponse,
  PushState,
  SessionExpired,
  SessionSignOutResponse,
  StandaloneCreateResponse,
  StandaloneRemoveResponse,
  SignInBeginResponse,
  SignInEndedEvent,
  WidgetRefreshableEvent,
  WidgetRefreshedEvent,
  WidgetStartedEvent,
  WidgetUnits,
  WindowChangedEvent,
} from './contract';

/** Where an attachment comes from. `camera` only where the host lists the
 * `camera.capture` capability. */
export type PickSource = 'photos' | 'files' | 'camera';

/** A file the user picked, pasted or dropped, read lazily. `stream` is
 * null for a file over the size the picker reads, and for one with a
 * `problem`. */
export type LocalFile = {
  name: string;
  type: string;
  size: number;
  image: boolean;
  /** A photo (the photo library or the camera): the message carries it as
   * an image the model sees, not as a file. */
  photo: boolean;
  stream: (() => ReadableStream<Uint8Array>) | null;
  /** A pasted or dropped photo, in place of `stream`: reads and scales it,
   * one photo at a time. Its bytes as the message carries them, or why there
   * are none: `photo`, nothing can be drawn of it. */
  prepare?: (signal: AbortSignal) => Promise<Blob | 'photo' | 'unreadable'>;
  /** Pasted or dropped, but no file a message can carry: a folder, one on
   * a network share, which the host does not let the app read, or one that
   * is gone. */
  problem?: 'folder' | 'remote' | 'unreadable';
};

/** A file the user pasted or dropped, before anything was read of it. */
export type HandedFile = {
  name: string;
  image: boolean;
  /** Finds out what it is, without reading it. Never rejects. */
  look: () => Promise<LocalFile>;
};

/** App sessions the host runs (`apps.*`). */
export interface HostApps {
  /** Runs the App, or finds the session already running it. */
  open(request: AppsOpenRequest): Promise<AppsOpenResponse>;
  /** Shows the instance's page at `path` in a session of its own, signed
   * in as the user (capability `pages`); `null` where the host shows
   * none, and pages open in the browser. */
  openPage: ((path: string) => Promise<AppsOpenResponse>) | null;
  /** Shows the session in the `HatchAppSurface` view `viewId`; `null`
   * where the host shows every session itself (no `apps.attach`).
   * `beside`: next to a screen, which goes on naming the window. */
  attach:
    | ((
        sessionId: string,
        viewId: string,
        beside?: boolean,
      ) => Promise<boolean>)
    | null;
  /** Ends the session; `byUser` when the user closes the App. */
  close(sessionId: string, byUser?: boolean): Promise<void>;
  /** An App session ended. */
  onClosed(listener: (event: AppsClosedEvent) => void): () => void;
  /** An App session asked to open an App (1.2; a host may never send it). */
  onNavigate(listener: (event: AppsNavigateEvent) => void): () => void;
  /** An App session is at another route, and `open` takes one that runs to
   * the route it names; `null` where the host does neither (`apps.route`). */
  onRoute: ((listener: (event: AppsRouteEvent) => void) => () => void) | null;
  /** The view a session attaches to (`apps.attach`): the host's
   * `HatchAppSurface` component, or the dev harness's stand-in. */
  Surface: (props: { viewId: string; onLayout: () => void }) => JSX.Element;
}

/** Desk widgets the host runs as App sessions (capability `widgets`). */
export interface HostWidgets {
  /** Also those of the `web` runtime (capability `widgets.web`). */
  readonly web: boolean;
  /** The card now spans `units`. */
  units(sessionId: string, units: WidgetUnits): void;
  /** Asks the widget to refresh; `refreshed` answers `requestId`. */
  refresh(sessionId: string, requestId: string): void;
  onStarted(listener: (event: WidgetStartedEvent) => void): () => void;
  onRefreshable(listener: (event: WidgetRefreshableEvent) => void): () => void;
  onRefreshed(listener: (event: WidgetRefreshedEvent) => void): () => void;
}

/** This device's push notifications (`push.*`). */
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

/** What the device's user allowed the Apps (capability `consents`). */
export interface HostConsents {
  list(): Promise<HostConsent[]>;
  /** Takes it back, with what the App kept on the device by it; whether the
   * App no longer has it. */
  withdraw(consent: ConsentsWithdrawRequest): Promise<boolean>;
}

/** The Apps' actions on the home screen (capability `actions`). */
export interface HostActions {
  /** What the App offers now, in its own order. */
  list(appId: string): Promise<HostAppAction[]>;
  /** Asks the launcher to put it on the home screen; whether that now asks
   * the user. */
  pin(action: ActionsPinRequest): Promise<boolean>;
}

/** The servers Apps have on this device (capability `servers`). */
export interface HostServers {
  /** The App sessions that have one now. */
  running(): readonly HostServer[];
  /** Ends one; the App may start it again. */
  stop(sessionId: string): Promise<void>;
}

/** `hatch:` links (capability `links`). */
export interface HostLinks {
  /** The user opened a link to a page of this instance. One the host sent
   * before anything listened reaches the first listener. */
  onOpen(listener: (event: LinkOpenEvent) => void): () => void;
}

/** The app's menu (capability `commands`). */
export interface HostCommands {
  /** The user chose a command about what the UI shows. */
  onCommand(listener: (event: CommandEvent) => void): () => void;
}

/** Applications of one App on this computer (capability `standalone`). */
export interface HostStandalone {
  /** Whether there is one of the App. */
  made(appId: string): Promise<boolean>;
  /** Makes it, or makes it again with the App's current name and icon. */
  create(appId: string): Promise<StandaloneCreateResponse>;
  /** Opens it; whether there was one to open. */
  open(appId: string): Promise<boolean>;
  /** Signs out of it and deletes it with its data. */
  remove(appId: string): Promise<StandaloneRemoveResponse>;
}

/** The Apps' items in this computer's menu bar (capability `menuBar`). */
export interface HostMenuBar {
  get(): Promise<MenuBarState>;
  /** Shows or hides the App's item. */
  set(appId: string, shown: boolean): Promise<MenuBarState>;
  /** Whether the system opens the app when the user logs in. */
  setOpenAtLogin(open: boolean): Promise<MenuBarOpenAtLoginResponse>;
  /** What `get` answers may have changed. */
  onChanged(listener: () => void): () => void;
}

/** The display's folds (capability `window`). */
export interface HostWindow {
  /** The folds across the surface: the host sends them once after `hello`
   * and again whenever they change; one sent before anything listened
   * reaches the first listener. */
  onChanged(listener: (event: WindowChangedEvent) => void): () => void;
}

/** Announcements of the central server (capability `announcements`),
 * in every engine, the picker too. */
export interface HostAnnouncements {
  /** The announcements to show: the host sends them once after `hello` and
   * again whenever they change; what it sent before anything listened
   * reaches the first listener. */
  onChanged(listener: (event: AnnouncementsChangedEvent) => void): () => void;
}

/** The instance picker (capability `instances`): only in an engine
 * the host started, signed out, from its built-in copy. */
export interface HostInstances {
  /** The saved instances. */
  list(): Promise<InstancesListResponse>;
  /** Checks that `origin` is a Hatch instance and saves it. */
  add(origin: string): Promise<InstancesAddResponse>;
  /** Signs out there and forgets the instance; whether it was saved. */
  remove(origin: string): Promise<boolean>;
  /** Runs the platform UI for a saved instance with a session: the host
   * stops this engine. */
  select(origin: string): Promise<InstancesSelectResponse>;
  /** Starts the native sign-in to a saved instance. */
  beginSignIn(origin: string): Promise<SignInBeginResponse>;
  /** Stops a sign-in; the host sends nothing more for it. */
  cancelSignIn(attemptId: string): void;
  /** A sign-in ended. */
  onSignInEnded(listener: (event: SignInEndedEvent) => void): () => void;
}

export interface HostApi {
  /** The host's answer to `hello`. */
  readonly hello: HelloResponse;
  /** Whether an App fills the screen over the UI: nobody sees it then,
   * though it stays laid out and the app in use. */
  covered(): boolean;
  /** The instance and the signed-in user; `null` while signed out. */
  session(): Promise<HostSession>;
  /** The host signed in again, switched or signed out. */
  onSessionChanged(listener: (session: HostSession) => void): () => void;
  /** Tells the host the instance refused the token. */
  sessionExpired(expired: SessionExpired): void;
  /** Opens a link outside the UI. */
  openUrl(url: string): Promise<void>;
  /** Saves a file of the instance (its address there): to the user's
   * Downloads folder, or on a phone where the user picks. Settles as the
   * download begins: the host itself says when one fails. `null` without
   * `downloads`. */
  readonly download: ((url: string) => Promise<void>) | null;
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
  /** `hatch:` links; `null` where the host opens none (no `links`). */
  readonly links: HostLinks | null;
  /** The app's menu; `null` where it has none (no `commands`). */
  readonly commands: HostCommands | null;
  /** Applications of one App; `null` where the host makes none (no
   * `standalone`). */
  readonly standalone: HostStandalone | null;
  /** The Apps' items in the menu bar; `null` where the host shows none (no
   * `menuBar`). */
  readonly menuBar: HostMenuBar | null;
  /** Takes what an open chat says, and shows nothing (`ChatText` in
   * `contract.ts`); `null` where the host needs none (no `chat.text`). */
  readonly ChatText:
    | ((props: ChatText & { onReveal: (key: string) => void }) => JSX.Element)
    | null;
  /** The display's folds; `null` where the host reports none (no
   * `window`): the UI then lays out as on a display that does not fold. */
  readonly window: HostWindow | null;
  /** The central server's announcements; `null` where the host gets
   * none (no `announcements`). */
  readonly announcements: HostAnnouncements | null;
  /** Signs out: the host ends every App session and sends
   * `session.changed` with `null`. Whether it signed out, or why it could
   * not; `null` where the host offers no sign-out here (no
   * `session.signOut`). */
  readonly signOut: (() => Promise<SessionSignOutResponse>) | null;
  /** Tells the host the user's theme changed on the instance, or an App's;
   * `null` where the host applies no theme of the user's (no `theme`). */
  readonly themeChanged: (() => void) | null;
  /** Tells the host which App's own theme the UI draws up to the window's
   * edges (`null`: none, the user's theme); `null` where the host draws every
   * App in the user's (no `appThemes`). */
  readonly themeShown: ((appId: string | null) => void) | null;
  /** Tells the host of notifications the instance no longer has, whose
   * pushes it takes off the screen; `null` without
   * `notifications.deleted`. */
  readonly notificationsDeleted:
    | ((notificationIds: readonly string[]) => void)
    | null;
  /** Hands the host the user's language; `null` without
   * `language`. */
  readonly languageChanged: ((language: string | null) => void) | null;
  /** Shows the host's open source notices; whether they opened.
   * `null` without `licenses`. */
  readonly showLicenses: (() => Promise<boolean>) | null;
  /** Puts `text` on the clipboard, and rejects when it did not get there.
   * Only a press may. `null` in an app without `clipboard.write`, where the
   * user can only select the text. */
  readonly copy: ((text: string) => Promise<void>) | null;
  /** What the device's user allowed the Apps here; `null` without
   * `consents`. */
  readonly consents: HostConsents | null;
  /** The Apps' actions on the home screen; `null` without `actions`. */
  readonly actions: HostActions | null;
  /** The Apps' servers on this device; `null` where they can have none (no
   * `servers`). */
  readonly servers: HostServers | null;
  /** The instance picker; `null` in any engine the host did not
   * start for it (no `instances`). */
  readonly instances: HostInstances | null;
  /** Leaves for the instance picker; whether the host shows it.
   * `null` without `instances.choose`. */
  readonly chooseInstance: (() => Promise<boolean>) | null;
}
