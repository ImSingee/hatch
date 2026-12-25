/**
 * Server-only: send Live Activity pushes and say what became of each. A
 * token APNs calls dead is reported, never the device's notification
 * destination: Live Activity tokens come and go on their own.
 */
import type { NotificationApnsEnvironment } from '~/db/schema';
import {
  APNS_ORIGINS,
  apnsTokenIsDead,
  invalidateProviderToken,
  sendApnsRequest,
  type ApnsSendRequest,
  type ApnsSendResult,
} from '../notifications/apns/client';
import {
  apnsSender,
  loadApnsCredentials,
  type ApnsCredentialSet,
  type ApnsDevice,
} from '../notifications/apns/store';

/** A Live Activity push iOS no longer wants after this long. */
const LIVE_ACTIVITY_PUSH_EXPIRY_MS = 60 * 60_000;
/** Pushes in flight at once. */
const CONCURRENCY = 8;

export type GlancePushDeps = {
  send?: (request: ApnsSendRequest) => Promise<ApnsSendResult>;
  origins?: Record<NotificationApnsEnvironment, string>;
  now?: () => Date;
};

/** A token with the app (`topic`, null for the default one) it belongs to. */
export type GlancePushTarget = ApnsDevice & { token: string };

export type GlancePushOutcome = 'sent' | 'dead' | 'failed';

/** One push per target, at most a few at a time; never throws. */
export async function sendLiveActivityPushes(
  targets: readonly GlancePushTarget[],
  body: string,
  deps: GlancePushDeps = {},
): Promise<GlancePushOutcome[]> {
  const send = deps.send ?? sendApnsRequest;
  const origins = deps.origins ?? APNS_ORIGINS;
  const now = deps.now ?? (() => new Date());
  if (targets.length === 0) return [];
  let credentials: ApnsCredentialSet;
  try {
    credentials = await loadApnsCredentials();
  } catch (error) {
    console.error('[glance] Reading the APNs credentials failed:', error);
    return targets.map(() => 'failed');
  }
  /** One warning per reason, however many devices share it. */
  const warned = new Set<string>();

  const pushOne = async (
    target: GlancePushTarget,
  ): Promise<GlancePushOutcome> => {
    const sender = apnsSender(credentials, target);
    if ('error' in sender) {
      if (!warned.has(sender.error)) {
        warned.add(sender.error);
        console.warn(`[glance] Live Activity push not sent: ${sender.error}`);
      }
      return 'failed';
    }
    const { teamId, key, topic } = sender;
    const request: ApnsSendRequest = {
      origin: origins[target.environment],
      teamId,
      key,
      topic: `${topic}.push-type.liveactivity`,
      deviceToken: target.token,
      payload: body,
      pushType: 'liveactivity',
      expiresAt: new Date(now().getTime() + LIVE_ACTIVITY_PUSH_EXPIRY_MS),
    };
    try {
      let result = await send(request);
      if (result.reason === 'ExpiredProviderToken') {
        invalidateProviderToken(teamId, key);
        result = await send(request);
      }
      if (result.status === 200) return 'sent';
      if (apnsTokenIsDead(result)) return 'dead';
      console.warn(
        `[glance] APNs refused a Live Activity push (${result.status} ${result.reason ?? ''}).`,
      );
      return 'failed';
    } catch (error) {
      console.warn('[glance] Live Activity push failed:', error);
      return 'failed';
    }
  };

  const outcomes: GlancePushOutcome[] = Array.from(
    { length: targets.length },
    () => 'failed',
  );
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const index = next++;
      outcomes[index] = await pushOne(targets[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker),
  );
  return outcomes;
}
