/** Shared types for delivery adapters (device, webhook, App). */
import type { schema } from '~/db';
import type {
  NotificationEvent,
  NotificationRecord,
  NotificationResponseRecord,
} from './contract';

export type DestinationRow =
  typeof schema.notificationDestinations.$inferSelect;

export type DeliveryContext = {
  deliveryId: string;
  /** 1-based attempt number of this delivery. */
  attempt: number;
  /** Derived from what this destination already received. */
  event: NotificationEvent;
  /** Outstanding alert requests are tracked per destination across edits. */
  silent?: boolean;
  notification: NotificationRecord;
  /** The answer to the notification's reply form, once given. */
  response: NotificationResponseRecord | null;
  destination: DestinationRow;
  /** Current slug of the source App, when the source is an App. */
  sourceSlug: string | null;
};

/** Optional side effects on the destination itself. */
type DestinationUpdate = {
  /** Disable the destination (e.g. APNs reports the token is gone). */
  disable?: boolean;
  /**
   * Remove the device destination because its sign-in session ended. The
   * removal re-checks the session, so a live device is never removed.
   */
  remove?: boolean;
  /** Record or clear a configuration error shown in settings. */
  lastError?: string | null;
  /**
   * Apply only while the device still has this APNs token for this app, so a
   * registration the phone replaced mid-delivery never blames the new one.
   */
  ifApns?: { token: string; topic: string };
};

export type DeliveryOutcome =
  | {
      kind: 'success';
      httpStatus?: number;
      /** Free-form result string returned by an App destination. */
      result?: string | null;
      destination?: DestinationUpdate;
    }
  | {
      kind: 'retry' | 'fail';
      error: string;
      httpStatus?: number;
      destination?: DestinationUpdate;
    };

export type DeliveryAdapter = (
  context: DeliveryContext,
) => Promise<DeliveryOutcome>;

/** Map an HTTP status to success / retryable / permanent failure. */
export function classifyHttpStatus(
  status: number,
): 'success' | 'retry' | 'fail' {
  if (status >= 200 && status < 300) return 'success';
  if (status === 408 || status === 429 || status >= 500) return 'retry';
  return 'fail';
}
