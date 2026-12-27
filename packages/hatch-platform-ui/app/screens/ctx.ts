/** What every screen gets: the host, the instance and the user. Apart
 * from `context.ts`, so state modules the unit tests load need no NSH
 * module but `nsh`'s signals. */
import type { MessageMode } from '../core/account';
import type { AppSummary } from '../core/apps';
import type { Instance } from '../core/instance';
import type { HostApi } from '../host/api';
import type { HostUser } from '../host/contract';
import type { AppThemes } from './app-themes-state';
import type { MentionApps } from './mentions-state';
import type { Models } from './models-state';

/** A page whose path may change while it stays the same one, as an App's does
 * when the App is renamed: `of` tells it from others. */
export type ScreenPage = { path: string; of: string };

/** The page of the instance's web that shows what a screen shows. `null`: the
 * screen has none of its own, so what it is in names it. `undefined`: not
 * known yet, as while a link's chat is looked for. */
export type ScreenPath = string | ScreenPage | null | undefined;

export type Ctx = {
  host: HostApi;
  instance: Instance;
  user: HostUser;
  /** Opens a web address: a page of the instance the UI has no screen for
   * inside the app, where the host shows pages, and anything else
   * outside. Rejects when nothing opened. */
  openUrl: (url: string) => Promise<void>;
  /** Shows the page of this UI at `path` (`linkTarget`), in a browser in this
   * tab. */
  openHere: (path: string) => void;
  /** A screen changed an App: its name, address, icon, state or pins. The
   * Apps list reads again; the Desk follows the instance's events. `gone`: it
   * was archived or deleted, and what runs of it ends. */
  appChanged: (app: AppSummary, gone?: boolean) => void;
  /** Calls `listener` when the user leaves a page of the instance that
   * showed inside the app, where they may have changed what a screen shows;
   * answers how to stop. */
  onPageLeft: (listener: () => void) => () => void;
  /** Says where on the web the calling screen's page is, while it is on
   * screen (`address.ts`). */
  showsAt: (path: () => ScreenPath) => void;
  /** Says when the calling screen holds what would be lost with the page in
   * a browser, which then asks before it goes (`leaving.ts`). */
  holdsUnsaved: (unsaved: () => boolean) => void;
  /** The token requests carry now: the host may replace it (a read
   * follows it). */
  token: () => string | null;
  /** The models messages can use, and the one new chats start with. */
  models: Models;
  /** How the user has messages delivered while the Agent works, as the
   * instance said last; `null`: it was not asked yet. */
  messageMode: () => MessageMode | null;
  /** The Apps a message can mention. */
  mentionApps: MentionApps;
  /** The themes the user gave Apps of their own. */
  appThemes: AppThemes;
};
