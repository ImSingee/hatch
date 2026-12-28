/** What the parts of an App's management page share. */
import type { Signal } from 'nsh';
import { t } from 'nsh/i18n';
import { UnsettledError } from '../core/app-manage';
import type { manageRequests } from '../core/app-manage';
import { errorText } from './context';
import type { Ctx } from './ctx';

export type ManagedApp = {
  ctx: Ctx;
  requests: ReturnType<typeof manageRequests>;
  /** What of the App is being changed now: one thing at a time. */
  busy: Signal<string | null>;
  /** The page made a change: reads the App again, and has the other screens
   * read what they show of it. */
  changed: () => Promise<void>;
  /** Calls `again` each time the page reads the App again, while what asked
   * for it is there. */
  also: (again: () => void) => void;
};

/** Why a change of the App failed, or that it may still be under way. */
export const changeErrorText = (error: unknown): string =>
  error instanceof UnsettledError
    ? t('appDetails.unsettled')
    : errorText(error);
