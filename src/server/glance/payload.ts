/**
 * Live Activity APNs payloads (`apns-push-type: liveactivity`), exactly as
 * `clients/phone-core/fixtures/glance/activity-push-*.json` show them. Unlike
 * notification pushes they are not encrypted: ActivityKit draws
 * `content-state` itself (`docs/glance.md`).
 */
import {
  GLANCE_ACTIVITY_PUSH_BYTES,
  glanceUtf8Bytes,
  type GlanceDocument,
} from '../../../packages/hatch-platform-api/glance';

/** The `ActivityAttributes` type every shell compiles in. */
export const GLANCE_ATTRIBUTES_TYPE = 'HatchGlanceAttributes';

export type LiveActivityAlert = { title: string; body: string };

/** What a push says about an activity: its whole current state. */
export type LiveActivityPushState = {
  appId: string;
  activityId: string;
  document: GlanceDocument;
  staleAt: Date | null;
  relevance: number | null;
  dismissAt: Date | null;
};

export type LiveActivityEvent = 'start' | 'update' | 'end';

const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

/**
 * The payload of one push. `start` goes to push-to-start tokens and asks
 * for the activity's update token (`input-push-token`, iOS 18); `update`
 * and `end` go to update tokens. `now` is the push's `timestamp`: iOS drops
 * a push older than the content it shows.
 */
export function liveActivityPayload(
  event: LiveActivityEvent,
  state: LiveActivityPushState,
  options: { now: Date; alert?: LiveActivityAlert | null },
): { aps: Record<string, unknown> } {
  const aps: Record<string, unknown> = {
    timestamp: seconds(options.now),
    event,
  };
  if (event === 'start') aps['input-push-token'] = 1;
  aps['content-state'] = state.document;
  if (event === 'start') {
    aps['attributes-type'] = GLANCE_ATTRIBUTES_TYPE;
    aps.attributes = { appId: state.appId, activityId: state.activityId };
  }
  if (options.alert) aps.alert = options.alert;
  if (event === 'end') {
    if (state.dismissAt) aps['dismissal-date'] = seconds(state.dismissAt);
  } else {
    if (state.staleAt) aps['stale-date'] = seconds(state.staleAt);
    if (state.relevance !== null) aps['relevance-score'] = state.relevance;
  }
  return { aps };
}

/** The payload as sent, and whether it fits APNs' 4096-byte limit. */
export function encodeLiveActivityPayload(payload: {
  aps: Record<string, unknown>;
}): { body: string; bytes: number; fits: boolean } {
  const body = JSON.stringify(payload);
  const bytes = glanceUtf8Bytes(body);
  return { body, bytes, fits: bytes <= GLANCE_ACTIVITY_PUSH_BYTES };
}
