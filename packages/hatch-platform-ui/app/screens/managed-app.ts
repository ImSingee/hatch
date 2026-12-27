/** What the parts of an App's management page share. */
import type { Signal } from 'nsh';
import type { manageRequests } from '../core/app-manage';
import type { Ctx } from './ctx';

export type ManagedApp = {
  ctx: Ctx;
  requests: ReturnType<typeof manageRequests>;
  /** What of the App is being changed now: one thing at a time. */
  busy: Signal<string | null>;
  /** The page made a change: reads the App again, and has the other screens
   * read what they show of it. */
  changed: () => Promise<void>;
};
