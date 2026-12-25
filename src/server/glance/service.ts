/**
 * Server-only: an App's glance surfaces (`docs/glance.md`). Its backend
 * stores widget layouts and a macOS menu bar item, and starts, updates and
 * ends Live Activities, which the platform pushes to every signed-in iOS
 * device; devices register the tokens those pushes need. The App runtime API,
 * the public AppService and NotificationService RPCs, and the CLI all call
 * these functions.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { z } from 'zod';
import { db, schema } from '~/db';
import type { JsonObject } from '~/db/schema';
import {
  effectiveGrants,
  effectiveNativeGrants,
  nativeDeclaration,
} from '~server/apps/native/grants';
import { AppError } from '~server/errors';
import { publishPlatformEvent } from '~server/platform-events';
import { sameApnsApp } from '~server/notifications/apns/store';
import {
  GLANCE_ACTIVITY_KEY,
  GLANCE_ACTIVITY_PUSH_BYTES,
  GLANCE_VERSION,
  GLANCE_WIDGET_ID,
  glanceIssuesText,
  validateGlanceDocument,
  validateGlanceMenuBar,
  type GlanceCapability,
  type GlanceDocument,
  type GlanceMenuBarDocument,
  type GlanceSurface,
  type GlanceValidation,
} from '../../../packages/hatch-platform-api/glance';
import {
  sendLiveActivityPushes,
  type GlancePushDeps,
  type GlancePushOutcome,
  type GlancePushTarget,
} from './apns';
import {
  encodeLiveActivityPayload,
  liveActivityPayload,
  type LiveActivityAlert,
  type LiveActivityEvent,
  type LiveActivityPushState,
} from './payload';

/** iOS ends a Live Activity this long after it started. */
export const LIVE_ACTIVITY_LIFETIME_MS = 8 * 60 * 60_000;

const ID = /^[0-9a-z]{26}$/i;
const TOKEN = /^[0-9a-f]{16,512}$/i;

function glanceError(code: string, message: string, status = 400): AppError {
  return new AppError(message, status, { code });
}

/**
 * Advisory-lock namespace for the (int, int) form of pg_advisory_xact_lock,
 * keyed by a device token. Namespaces 1-11 are taken elsewhere (see
 * `platform-config.ts`, `theme-settings.ts`, `native/signing-keys.ts`).
 */
const GLANCE_TOKEN_LOCK_NS = 12;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Serialize registrations of one token: each clears the token from other
 * rows before storing it, which two concurrent registrations would both
 * pass before either stored it. Locks in a fixed order, so two calls with
 * the same two tokens cannot deadlock.
 */
async function lockTokens(tx: Tx, values: (string | null | undefined)[]) {
  const tokens = [...new Set(values.filter((value) => !!value))].sort();
  for (const value of tokens) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(${GLANCE_TOKEN_LOCK_NS}, hashtext(${value}))`,
    );
  }
}

/**
 * The App's standing for `capability` now: null when it is missing,
 * archived or has no live deployment; otherwise that deployment and whether
 * the capability is in effect there (declared and granted). Read on every
 * use, so a revoke, a redeploy or an archive takes effect at once. The App
 * glance endpoints and the operator and device paths all decide by it.
 */
export async function glanceCapabilityStanding(
  appId: string,
  capability: GlanceCapability,
): Promise<{ deploymentId: string; inEffect: boolean } | null> {
  const app = await db.query.apps.findFirst({
    where: { id: appId },
    columns: { status: true, currentDeploymentId: true },
  });
  if (!app || app.status === 'archived' || !app.currentDeploymentId) {
    return null;
  }
  const deployment = await db.query.deployments.findFirst({
    where: { id: app.currentDeploymentId, appId },
    columns: { manifestNormalized: true },
  });
  const grants = await effectiveNativeGrants(
    appId,
    deployment?.manifestNormalized,
  );
  return {
    deploymentId: app.currentDeploymentId,
    inEffect: grants.some((grant) => grant.capability === capability),
  };
}

/** Whether the App may use `capability` now (see `glanceCapabilityStanding`). */
export async function glanceCapabilityInEffect(
  appId: string,
  capability: GlanceCapability,
): Promise<boolean> {
  return (await glanceCapabilityStanding(appId, capability))?.inEffect ?? false;
}

/** ================== views ================== */

export type GlanceWidgetView = {
  appId: string;
  widgetId: string;
  document: GlanceDocument;
  updatedAt: string;
};

export type LiveActivityView = {
  id: string;
  appId: string;
  key: string | null;
  state: 'active' | 'ended';
  document: GlanceDocument;
  staleAt: string | null;
  relevance: number | null;
  dismissAt: string | null;
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
  /** The time iOS orders its content by, not one to show. */
  pushAt: string;
};

/**
 * Where a push went: iOS devices addressed, accepted by APNs and refused.
 * Nothing is pushed to Android (the platform has no FCM): its app reads the
 * activities itself.
 */
export type GlanceDelivery = {
  ios: { devices: number; sent: number; failed: number };
  android: 'unsupported';
};

type ActivityRow = typeof schema.appLiveActivities.$inferSelect;

const iso = (date: Date | null) => date?.toISOString() ?? null;

/**
 * The push `timestamp` of the activity's current version when it goes out at
 * `now`. An end may reach a device long after it was written (a late token);
 * an update keeps its version's own time, so a later change's push is newer.
 */
function pushTime(row: ActivityRow, now: Date): Date {
  return row.state === 'ended'
    ? new Date(Math.max(now.getTime(), row.pushAt.getTime()))
    : row.pushAt;
}

function activityView(row: ActivityRow, now: Date): LiveActivityView {
  return {
    id: row.id,
    appId: row.appId,
    key: row.key,
    state: row.state,
    document: row.document as GlanceDocument,
    staleAt: iso(row.staleAt),
    relevance: row.relevance,
    dismissAt: iso(row.dismissAt),
    startedAt: row.startedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    endedAt: iso(row.endedAt),
    pushAt: pushTime(row, now).toISOString(),
  };
}

/** What the App backend gets back: no document, it sent that. */
function activitySummary(row: ActivityRow) {
  return {
    id: row.id,
    key: row.key,
    state: row.state,
    startedAt: row.startedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    endedAt: iso(row.endedAt),
  };
}

function delivery(outcomes: readonly GlancePushOutcome[]): GlanceDelivery {
  const sent = outcomes.filter((outcome) => outcome === 'sent').length;
  return {
    ios: { devices: outcomes.length, sent, failed: outcomes.length - sent },
    android: 'unsupported',
  };
}

/** ================== requests from the App backend ================== */

const alertSchema = z.strictObject({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(400),
});
const dateSchema = z.iso.datetime({ offset: true });
const relevanceSchema = z.number().min(0).max(100);
const refShape = {
  id: z.string().regex(ID, 'must be a Live Activity id').optional(),
  key: z.string().regex(GLANCE_ACTIVITY_KEY, 'is not a valid key').optional(),
};

const widgetUpdateSchema = z.strictObject({
  id: z.string().regex(GLANCE_WIDGET_ID, 'must be a widget id'),
  layouts: z.unknown(),
  data: z.unknown().optional(),
  route: z.unknown().optional(),
});
const widgetRemoveSchema = z.strictObject({
  id: z.string().regex(GLANCE_WIDGET_ID, 'must be a widget id'),
});
const menuBarUpdateSchema = z.strictObject({
  layouts: z.unknown(),
  data: z.unknown().optional(),
  route: z.unknown().optional(),
});
const menuBarRemoveSchema = z.strictObject({});
const startSchema = z.strictObject({
  key: refShape.key,
  layouts: z.unknown(),
  data: z.unknown().optional(),
  route: z.unknown().optional(),
  alert: alertSchema,
  staleAt: dateSchema.optional(),
  relevance: relevanceSchema.optional(),
});
const updateSchema = z.strictObject({
  ...refShape,
  layouts: z.unknown().optional(),
  data: z.unknown().optional(),
  route: z.unknown().optional(),
  alert: alertSchema.optional(),
  staleAt: dateSchema.nullable().optional(),
  relevance: relevanceSchema.optional(),
});
const endSchema = z.strictObject({
  ...refShape,
  layouts: z.unknown().optional(),
  data: z.unknown().optional(),
  dismissAt: dateSchema.optional(),
});

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const message = result.error.issues
    .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
    .join('; ');
  throw glanceError('GLANCE_INVALID_REQUEST', message);
}

/** A whole document `validate` accepts, or a 400 naming every problem. */
function checkedParts<T>(
  validate: (candidate: unknown) => GlanceValidation<T>,
  parts: { layouts: unknown; data?: unknown; route?: unknown },
): T {
  const candidate: Record<string, unknown> = {
    v: GLANCE_VERSION,
    layouts: parts.layouts,
  };
  if (parts.data !== undefined) candidate.data = parts.data;
  if (parts.route !== undefined && parts.route !== null) {
    candidate.route = parts.route;
  }
  const result = validate(candidate);
  if (!result.ok) {
    throw glanceError(
      'GLANCE_INVALID_DOCUMENT',
      glanceIssuesText(result.issues),
    );
  }
  return result.document;
}

/** A whole document for `surface`. */
const checkedDocument = (
  surface: GlanceSurface,
  parts: Parameters<typeof checkedParts>[1],
): GlanceDocument =>
  checkedParts(
    (candidate) => validateGlanceDocument(candidate, surface),
    parts,
  );

export async function updateGlanceWidget(
  appId: string,
  input: unknown,
): Promise<{ widget: { id: string; updatedAt: string } }> {
  const request = parse(widgetUpdateSchema, input);
  const document = checkedDocument('widget', request);
  const [row] = await db
    .insert(schema.appGlanceWidgets)
    .values({
      appId,
      widgetId: request.id,
      document: document as JsonObject,
    })
    .onConflictDoUpdate({
      target: [schema.appGlanceWidgets.appId, schema.appGlanceWidgets.widgetId],
      set: { document: document as JsonObject, updatedAt: new Date() },
    })
    .returning();
  return {
    widget: { id: row.widgetId, updatedAt: row.updatedAt.toISOString() },
  };
}

export async function removeGlanceWidget(
  appId: string,
  input: unknown,
): Promise<{ removed: boolean }> {
  const request = parse(widgetRemoveSchema, input);
  const removed = await db
    .delete(schema.appGlanceWidgets)
    .where(
      and(
        eq(schema.appGlanceWidgets.appId, appId),
        eq(schema.appGlanceWidgets.widgetId, request.id),
      ),
    )
    .returning({ widgetId: schema.appGlanceWidgets.widgetId });
  return { removed: removed.length > 0 };
}

/**
 * Store the App's menu bar item, replacing the one it had. Hosts are told
 * only when the document changed, so a backend may store it as often as it
 * likes.
 */
export async function updateMenuBarItem(
  appId: string,
  input: unknown,
): Promise<{ item: { updatedAt: string } }> {
  const document = checkedParts(
    validateGlanceMenuBar,
    parse(menuBarUpdateSchema, input),
  ) as JsonObject;
  const items = schema.appMenuBarItems;
  const { row, changed } = await db.transaction(async (tx) => {
    const [stored] = await tx
      .insert(items)
      .values({ appId, document })
      .onConflictDoUpdate({
        target: items.appId,
        set: { document, updatedAt: new Date() },
        setWhere: sql`${items.document} is distinct from excluded.document`,
      })
      .returning();
    if (stored) return { row: stored, changed: true };
    // Unchanged: the refused update still holds the row.
    const [kept] = await tx.select().from(items).where(eq(items.appId, appId));
    return { row: kept, changed: false };
  });
  if (changed) publishPlatformEvent({ type: 'menu-bar.updated', appId });
  return { item: { updatedAt: row.updatedAt.toISOString() } };
}

export async function removeMenuBarItem(
  appId: string,
  input: unknown,
): Promise<{ removed: boolean }> {
  parse(menuBarRemoveSchema, input);
  const removed = await db
    .delete(schema.appMenuBarItems)
    .where(eq(schema.appMenuBarItems.appId, appId))
    .returning({ appId: schema.appMenuBarItems.appId });
  if (removed.length === 0) return { removed: false };
  publishPlatformEvent({ type: 'menu-bar.updated', appId });
  return { removed: true };
}

/**
 * Activities iOS has ended by now are ended here too, as of the moment iOS
 * ended them (or their last change, if one was written later), so
 * `endedAt` and `updatedAt` agree. The end is a new version: its push
 * timestamp is a second after the last one at least (as `changeActivity`
 * stamps changes), so its push is never older than an update a device got.
 */
async function endExpiredActivities(appId: string, now: Date): Promise<void> {
  const activities = schema.appLiveActivities;
  const endedAt = sql`greatest(${activities.startedAt} + interval '8 hours', ${activities.updatedAt})`;
  await db
    .update(activities)
    .set({
      state: 'ended',
      endedAt,
      updatedAt: endedAt,
      pushAt: sql`greatest(${now.toISOString()}::timestamptz, ${activities.pushAt} + interval '1 second')`,
    })
    .where(
      and(
        eq(activities.appId, appId),
        eq(activities.state, 'active'),
        lt(
          activities.startedAt,
          new Date(now.getTime() - LIVE_ACTIVITY_LIFETIME_MS),
        ),
      ),
    );
}

function pushState(row: ActivityRow): LiveActivityPushState {
  return {
    appId: row.appId,
    activityId: row.id,
    document: row.document as GlanceDocument,
    staleAt: row.staleAt,
    relevance: row.relevance,
    dismissAt: row.dismissAt,
  };
}

/** The encoded payload, or a 413 when Apple would refuse it. */
function encodedPush(
  event: LiveActivityEvent,
  state: LiveActivityPushState,
  now: Date,
  alert?: LiveActivityAlert | null,
): string {
  const encoded = encodeLiveActivityPayload(
    liveActivityPayload(event, state, { now, alert }),
  );
  if (!encoded.fits) {
    throw glanceError(
      'GLANCE_PUSH_TOO_LARGE',
      `The Live Activity push would be ${encoded.bytes} bytes; APNs accepts ${GLANCE_ACTIVITY_PUSH_BYTES}. Shorten the layouts or data.`,
      413,
    );
  }
  return encoded.body;
}

const clock = (deps: GlancePushDeps) => (deps.now ?? (() => new Date()))();

/**
 * Devices that can receive an App's pushes now: enabled, signed in, and not
 * made for another App.
 */
function liveDevice(appId: string, now: Date) {
  const destinations = schema.notificationDestinations;
  return and(
    eq(destinations.type, 'device'),
    eq(destinations.enabled, true),
    gt(schema.session.expiresAt, now),
    or(isNull(destinations.onlyAppId), eq(destinations.onlyAppId, appId)),
  );
}

async function pushToStartTargets(appId: string, now: Date) {
  const tokens = schema.notificationGlanceTokens;
  const destinations = schema.notificationDestinations;
  return db
    .select({
      token: tokens.pushToStartToken,
      environment: destinations.apnsEnvironment,
      topic: destinations.apnsTopic,
      destinationId: destinations.id,
    })
    .from(tokens)
    .innerJoin(destinations, eq(destinations.id, tokens.destinationId))
    .innerJoin(schema.session, eq(schema.session.id, destinations.sessionId))
    .where(and(isNotNull(tokens.pushToStartToken), liveDevice(appId, now)));
}

async function updateTargets(
  { id, appId }: Pick<ActivityRow, 'id' | 'appId'>,
  now: Date,
) {
  const tokens = schema.appLiveActivityTokens;
  const destinations = schema.notificationDestinations;
  return db
    .select({
      token: tokens.token,
      environment: destinations.apnsEnvironment,
      topic: destinations.apnsTopic,
      destinationId: destinations.id,
    })
    .from(tokens)
    .innerJoin(destinations, eq(destinations.id, tokens.destinationId))
    .innerJoin(schema.session, eq(schema.session.id, destinations.sessionId))
    .where(and(eq(tokens.activityId, id), liveDevice(appId, now)));
}

/** A push target with the device it was registered for. */
type DeviceTarget = GlancePushTarget & { destinationId: string };

function usable(
  rows: {
    token: string | null;
    environment: string | null;
    topic: string | null;
    destinationId: string;
  }[],
): DeviceTarget[] {
  return rows.flatMap((row) =>
    row.token &&
    (row.environment === 'sandbox' || row.environment === 'production')
      ? [
          {
            token: row.token,
            environment: row.environment,
            topic: row.topic,
            destinationId: row.destinationId,
          },
        ]
      : [],
  );
}

/** Which registration a push went to: a push-to-start token, or one activity's update token. */
type PushKind = { kind: 'start' } | { kind: 'update'; activityId: string };

/**
 * Push, then forget the tokens APNs says are gone. The delivery report
 * stands whether or not forgetting them works.
 */
async function fanOut(
  push: PushKind,
  targets: DeviceTarget[],
  body: string,
  deps: GlancePushDeps,
): Promise<GlanceDelivery> {
  const outcomes = await sendLiveActivityPushes(targets, body, deps);
  for (const [index, target] of targets.entries()) {
    if (outcomes[index] !== 'dead') continue;
    try {
      await forgetDeadToken(push, target);
    } catch (error) {
      console.warn('[glance] Forgetting a dead token failed:', error);
    }
  }
  return delivery(outcomes);
}

/**
 * Forget only the registration that was sent: the same token on the same
 * device, still for the same app and APNs environment (and for an update
 * token, the same activity). The token may have moved to another device, or
 * the device to another app or environment, while the push was out.
 */
async function forgetDeadToken(
  push: PushKind,
  { token, environment, topic, destinationId }: DeviceTarget,
): Promise<void> {
  const destinations = schema.notificationDestinations;
  const sameDevice = db
    .select({ id: destinations.id })
    .from(destinations)
    .where(
      and(
        eq(destinations.id, destinationId),
        eq(destinations.apnsEnvironment, environment),
        sameApnsApp(topic),
      ),
    );
  if (push.kind === 'start') {
    const tokens = schema.notificationGlanceTokens;
    await db
      .update(tokens)
      .set({ pushToStartToken: null })
      .where(
        and(
          inArray(tokens.destinationId, sameDevice),
          eq(tokens.pushToStartToken, token),
        ),
      );
    return;
  }
  const tokens = schema.appLiveActivityTokens;
  await db
    .delete(tokens)
    .where(
      and(
        eq(tokens.activityId, push.activityId),
        inArray(tokens.destinationId, sameDevice),
        eq(tokens.token, token),
      ),
    );
}

export type LiveActivityResult = {
  activity: ReturnType<typeof activitySummary>;
  delivery: GlanceDelivery;
};

export async function startLiveActivity(
  appId: string,
  input: unknown,
  deps: GlancePushDeps = {},
): Promise<LiveActivityResult> {
  const now = (deps.now ?? (() => new Date()))();
  const request = parse(startSchema, input);
  const document = checkedDocument('live-activity', request);
  const staleAt = request.staleAt ? new Date(request.staleAt) : null;
  const relevance = request.relevance ?? null;
  await endExpiredActivities(appId, now);

  const draft = {
    appId,
    key: request.key ?? null,
    document: document as JsonObject,
    staleAt,
    relevance,
  };
  // Check the push against Apple's limit before anything is stored; the
  // real id has the same length.
  encodedPush('start', pushState(draftRow(draft, now)), now, request.alert);

  let row: ActivityRow;
  try {
    [row] = await db
      .insert(schema.appLiveActivities)
      .values({ ...draft, startedAt: now, updatedAt: now, pushAt: now })
      .returning();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw glanceError(
        'GLANCE_ACTIVITY_KEY_IN_USE',
        `An active Live Activity of this App already has the key "${request.key}". Update or end it first.`,
        409,
      );
    }
    throw error;
  }
  const body = encodedPush('start', pushState(row), now, request.alert);
  // Devices signed in when they are picked, not when the request began.
  const targets = usable(await pushToStartTargets(row.appId, clock(deps)));
  return {
    activity: activitySummary(row),
    delivery: await fanOut({ kind: 'start' }, targets, body, deps),
  };
}

function draftRow(
  draft: {
    appId: string;
    key: string | null;
    document: JsonObject;
    staleAt: Date | null;
    relevance: number | null;
  },
  now: Date,
): ActivityRow {
  return {
    id: '0'.repeat(26),
    state: 'active',
    dismissAt: null,
    startedAt: now,
    updatedAt: now,
    endedAt: null,
    pushAt: now,
    ...draft,
  };
}

function isUniqueViolation(error: unknown): boolean {
  for (let current = error; current;) {
    if ((current as { code?: unknown }).code === '23505') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

type ActivityRef = { id?: string; key?: string };

function refWhere(appId: string, ref: ActivityRef) {
  const activities = schema.appLiveActivities;
  if (ref.id && !ref.key) {
    return and(
      eq(activities.appId, appId),
      eq(activities.id, ref.id.toLowerCase()),
    );
  }
  if (ref.key && !ref.id) {
    return and(
      eq(activities.appId, appId),
      eq(activities.key, ref.key),
      eq(activities.state, 'active'),
    );
  }
  throw glanceError(
    'GLANCE_INVALID_REQUEST',
    'Name the Live Activity by exactly one of id or key.',
  );
}

/**
 * Change an activity under a row lock, then push its new state. `change`
 * returns the new column values and the push event; it throws to refuse.
 *
 * The change's time (`updatedAt`, and `endedAt` for an end) is the clock,
 * read under the lock. Its push `timestamp` (`pushAt`) always moves on by
 * at least a second: iOS shows the push with the newest `timestamp`, which
 * APNs takes in whole seconds, and Apple does not say what it does with two
 * equal ones (or promise delivery order). So every change of an activity
 * carries a later timestamp than the one before, in the order the changes
 * were written, not the order their requests began. The bound: an App that
 * changes one activity more than once a second gets push timestamps ahead
 * of the clock, by one second for each change beyond that rate. The lead
 * shrinks only by the seconds the App leaves without a change, so the
 * stamps meet the clock again once it has left as many as it ran ahead.
 * Only pushes carry these stamps; the activity's own times stay the clock.
 */
async function changeActivity(
  appId: string,
  ref: ActivityRef,
  now: Date,
  change: (
    row: ActivityRow,
    at: Date,
  ) => {
    set: Partial<ActivityRow>;
    event: 'update' | 'end';
    alert?: LiveActivityAlert | null;
  },
  deps: GlancePushDeps,
): Promise<LiveActivityResult> {
  const where = refWhere(appId, ref);
  await endExpiredActivities(appId, now);
  const { row, body } = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(schema.appLiveActivities)
      .where(where)
      .for('update');
    if (!current) {
      throw glanceError(
        'GLANCE_ACTIVITY_NOT_FOUND',
        ref.id
          ? `This App has no Live Activity ${ref.id}.`
          : `This App has no active Live Activity with the key "${ref.key}".`,
        404,
      );
    }
    if (current.state === 'ended') {
      throw glanceError(
        'GLANCE_ACTIVITY_ENDED',
        `Live Activity ${current.id} has ended.`,
        409,
      );
    }
    const wall = clock(deps).getTime();
    // Never before the last change, whatever another server's clock said.
    const at = new Date(Math.max(wall, current.updatedAt.getTime()));
    // A whole second after the current version's push: its timestamp is
    // greater, and a change is never stamped as the start itself (catch-ups
    // compare the two).
    const pushAt = new Date(Math.max(wall, current.pushAt.getTime() + 1000));
    const next = change(current, at);
    const set = { ...next.set, updatedAt: at, pushAt };
    const merged: ActivityRow = { ...current, ...set };
    // Refuse before writing: the push must fit.
    const encoded = encodedPush(
      next.event,
      pushState(merged),
      pushAt,
      next.alert,
    );
    const [written] = await tx
      .update(schema.appLiveActivities)
      .set(set)
      .where(eq(schema.appLiveActivities.id, current.id))
      .returning();
    return { row: written, body: encoded };
  });
  // Devices signed in when they are picked, after the wait for the lock.
  const targets = usable(await updateTargets(row, clock(deps)));
  return {
    activity: activitySummary(row),
    delivery: await fanOut(
      { kind: 'update', activityId: row.id },
      targets,
      body,
      deps,
    ),
  };
}

/** The document after an update: each given part replaces the current one. */
function mergedDocument(
  current: GlanceDocument,
  parts: { layouts?: unknown; data?: unknown; route?: unknown },
): GlanceDocument {
  const route =
    parts.route === undefined ? current.route : (parts.route ?? undefined);
  return checkedDocument('live-activity', {
    layouts: parts.layouts ?? current.layouts,
    data: parts.data ?? current.data,
    route,
  });
}

export async function updateLiveActivity(
  appId: string,
  input: unknown,
  deps: GlancePushDeps = {},
): Promise<LiveActivityResult> {
  const now = (deps.now ?? (() => new Date()))();
  const request = parse(updateSchema, input);
  return changeActivity(
    appId,
    request,
    now,
    (row) => {
      const document = mergedDocument(row.document as GlanceDocument, request);
      return {
        set: {
          document: document as JsonObject,
          ...(request.staleAt !== undefined
            ? { staleAt: request.staleAt ? new Date(request.staleAt) : null }
            : {}),
          ...(request.relevance !== undefined
            ? { relevance: request.relevance }
            : {}),
        },
        event: 'update',
        alert: request.alert,
      };
    },
    deps,
  );
}

export async function endLiveActivity(
  appId: string,
  input: unknown,
  deps: GlancePushDeps = {},
): Promise<LiveActivityResult> {
  const now = (deps.now ?? (() => new Date()))();
  const request = parse(endSchema, input);
  return changeActivity(
    appId,
    request,
    now,
    (row, at) => {
      const document = mergedDocument(row.document as GlanceDocument, request);
      return {
        set: {
          document: document as JsonObject,
          state: 'ended',
          endedAt: at,
          ...(request.dismissAt
            ? { dismissAt: new Date(request.dismissAt) }
            : {}),
        },
        event: 'end',
      };
    },
    deps,
  );
}

/** ================== operators: RPCs and the CLI ================== */

export const GLANCE_PAGE_MAX = 100;

/**
 * An App's widget layouts by widget id; `cursor` is the last id. Only while
 * the App may use widgets: an archived App's, or one whose `widget` grant
 * is revoked or no longer declared, are kept but not listed, and come back
 * with the grant (as grants themselves do across deploys).
 */
export async function listGlanceWidgets(
  appId: string,
  options: { limit?: number; cursor?: string } = {},
): Promise<{ widgets: GlanceWidgetView[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), GLANCE_PAGE_MAX);
  if (options.cursor !== undefined && !GLANCE_WIDGET_ID.test(options.cursor)) {
    throw glanceError('GLANCE_INVALID_REQUEST', 'cursor is not a widget id.');
  }
  if (!(await glanceCapabilityInEffect(appId, 'widget'))) {
    return { widgets: [], nextCursor: null };
  }
  const widgets = schema.appGlanceWidgets;
  const rows = await db
    .select()
    .from(widgets)
    .where(
      and(
        eq(widgets.appId, appId),
        options.cursor ? gt(widgets.widgetId, options.cursor) : undefined,
      ),
    )
    .orderBy(asc(widgets.widgetId))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    widgets: page.map((row) => ({
      appId: row.appId,
      widgetId: row.widgetId,
      document: row.document as GlanceDocument,
      updatedAt: row.updatedAt.toISOString(),
    })),
    nextCursor: rows.length > limit ? page[page.length - 1].widgetId : null,
  };
}

export type MenuBarItemView = {
  appId: string;
  slug: string;
  name: string;
  document: GlanceMenuBarDocument;
  updatedAt: string;
};

/**
 * The menu bar items hosts draw: of every App (or `appId` alone) that may
 * have one now, that is, deployed with the capability declared and granted.
 * The App granted it first comes first; a host with too little room draws
 * the first ones.
 */
export async function listMenuBarItems(
  options: { appId?: string } = {},
): Promise<MenuBarItemView[]> {
  const { apps, appMenuBarItems, appNativeGrants, deployments } = schema;
  const rows = await db
    .select({
      appId: apps.id,
      slug: apps.slug,
      name: apps.name,
      document: appMenuBarItems.document,
      updatedAt: appMenuBarItems.updatedAt,
      manifest: deployments.manifestNormalized,
      capability: appNativeGrants.capability,
      params: appNativeGrants.params,
    })
    .from(appMenuBarItems)
    .innerJoin(apps, eq(apps.id, appMenuBarItems.appId))
    .innerJoin(deployments, eq(deployments.id, apps.currentDeploymentId))
    .innerJoin(
      appNativeGrants,
      and(
        eq(appNativeGrants.appId, apps.id),
        eq(appNativeGrants.capability, 'menu-bar'),
      ),
    )
    .where(
      and(
        ne(apps.status, 'archived'),
        options.appId ? eq(apps.id, options.appId) : undefined,
      ),
    )
    .orderBy(asc(appNativeGrants.grantedAt), asc(apps.id));
  return rows
    .filter((row) =>
      effectiveGrants(nativeDeclaration(row.manifest).declared, [row]).some(
        (grant) => grant.capability === 'menu-bar',
      ),
    )
    .map((row) => ({
      appId: row.appId,
      slug: row.slug,
      name: row.name,
      document: row.document as GlanceMenuBarDocument,
      updatedAt: row.updatedAt.toISOString(),
    }));
}

/**
 * An App's Live Activities, newest first. `cursor` is the last id of the
 * previous page.
 */
export async function listLiveActivities(
  appId: string,
  options: { state?: 'active' | 'ended'; limit?: number; cursor?: string },
  now = new Date(),
): Promise<{ activities: LiveActivityView[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), GLANCE_PAGE_MAX);
  if (options.cursor !== undefined && !ID.test(options.cursor)) {
    throw glanceError(
      'GLANCE_INVALID_REQUEST',
      'cursor is not a Live Activity id.',
    );
  }
  await endExpiredActivities(appId, now);
  const activities = schema.appLiveActivities;
  const rows = await db
    .select()
    .from(activities)
    .where(
      and(
        eq(activities.appId, appId),
        options.state ? eq(activities.state, options.state) : undefined,
        options.cursor
          ? lt(activities.id, options.cursor.toLowerCase())
          : undefined,
      ),
    )
    .orderBy(desc(activities.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    activities: page.map((row) => activityView(row, now)),
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
  };
}

/**
 * End an activity from outside the App (a person or the Agent): its last
 * content stays on the lock screen until iOS removes it. Needs no grant, so
 * an activity can be cleaned up after the grant is revoked.
 */
export async function endLiveActivityAsOperator(
  appId: string,
  activityId: string,
  deps: GlancePushDeps = {},
): Promise<{ activity: LiveActivityView; delivery: GlanceDelivery }> {
  if (!ID.test(activityId)) {
    throw glanceError('GLANCE_INVALID_REQUEST', 'activity id is not valid.');
  }
  const result = await endLiveActivity(appId, { id: activityId }, deps);
  const row = await db.query.appLiveActivities.findFirst({
    where: { id: result.activity.id },
  });
  return {
    activity: activityView(row!, clock(deps)),
    delivery: result.delivery,
  };
}

/** ================== device registration ================== */

async function deviceDestination(sessionId: string) {
  const destination = await db.query.notificationDestinations.findFirst({
    where: { sessionId, type: 'device' },
    columns: { id: true },
  });
  if (!destination) {
    throw glanceError(
      'DEVICE_NOT_REGISTERED',
      'Register this device for notifications (RegisterDevice) first.',
      409,
    );
  }
  return destination;
}

function token(value: string, name: string): string {
  if (!TOKEN.test(value)) {
    throw glanceError('GLANCE_INVALID_REQUEST', `${name} is malformed.`);
  }
  return value.toLowerCase();
}

/**
 * The calling device's glance tokens. Omitted keeps a token, empty clears
 * it; a token another device held moves here (the same phone signed in
 * again).
 */
export async function registerGlanceTokens(
  sessionId: string,
  input: { pushToStartToken?: string; widgetPushToken?: string },
): Promise<void> {
  const destination = await deviceDestination(sessionId);
  const tokens = schema.notificationGlanceTokens;
  const values: {
    pushToStartToken?: string | null;
    widgetPushToken?: string | null;
  } = {};
  if (input.pushToStartToken !== undefined) {
    values.pushToStartToken = input.pushToStartToken
      ? token(input.pushToStartToken, 'pushToStartToken')
      : null;
  }
  if (input.widgetPushToken !== undefined) {
    values.widgetPushToken = input.widgetPushToken
      ? token(input.widgetPushToken, 'widgetPushToken')
      : null;
  }
  await db.transaction(async (tx) => {
    await lockTokens(tx, [values.pushToStartToken, values.widgetPushToken]);
    if (values.pushToStartToken) {
      await tx
        .update(tokens)
        .set({ pushToStartToken: null })
        .where(
          and(
            eq(tokens.pushToStartToken, values.pushToStartToken),
            ne(tokens.destinationId, destination.id),
          ),
        );
    }
    if (values.widgetPushToken) {
      await tx
        .update(tokens)
        .set({ widgetPushToken: null })
        .where(
          and(
            eq(tokens.widgetPushToken, values.widgetPushToken),
            ne(tokens.destinationId, destination.id),
          ),
        );
    }
    await tx
      .insert(tokens)
      .values({ destinationId: destination.id, ...values })
      .onConflictDoUpdate({
        target: tokens.destinationId,
        set: { ...values, updatedAt: new Date() },
      });
  });
}

/**
 * The calling device's update token for an activity; empty forgets it.
 * When the activity changed after it started, the token gets its current
 * state at once, since the pushes before it never reached this device.
 *
 * The token is stored under a share lock on the activity, so it is
 * serialized with `changeActivity`: a change that commits first is read
 * here and caught up, and a change that waits for this registration finds
 * the token among its targets.
 *
 * An activity past iOS's 8 hours is ended first, so its catch-up is the
 * end. An update catch-up needs the App active with `live-activity` in
 * effect, like the App's own updates; an end goes regardless, like an
 * operator's end, since it only takes the activity down.
 */
export async function registerLiveActivityToken(
  sessionId: string,
  input: { activityId: string; token: string },
  deps: GlancePushDeps = {},
): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  const destination = await deviceDestination(sessionId);
  if (!ID.test(input.activityId)) {
    throw glanceError('GLANCE_INVALID_REQUEST', 'activityId is malformed.');
  }
  const activityId = input.activityId.toLowerCase();
  const value = input.token ? token(input.token, 'token') : null;
  const tokens = schema.appLiveActivityTokens;
  const owner = await db.query.appLiveActivities.findFirst({
    where: { id: activityId },
    columns: { appId: true },
  });
  if (owner) await endExpiredActivities(owner.appId, now);
  const activity = await db.transaction(async (tx) => {
    await lockTokens(tx, [value]);
    const [row] = await tx
      .select()
      .from(schema.appLiveActivities)
      .where(eq(schema.appLiveActivities.id, activityId))
      .for('share');
    if (!row) {
      throw glanceError(
        'GLANCE_ACTIVITY_NOT_FOUND',
        `There is no Live Activity ${activityId}.`,
        404,
      );
    }
    if (value === null) {
      await tx
        .delete(tokens)
        .where(
          and(
            eq(tokens.activityId, activityId),
            eq(tokens.destinationId, destination.id),
          ),
        );
      return row;
    }
    await tx
      .delete(tokens)
      .where(
        and(
          eq(tokens.token, value),
          sql`(${tokens.activityId}, ${tokens.destinationId}) <> (${activityId}, ${destination.id})`,
        ),
      );
    await tx
      .insert(tokens)
      .values({ activityId, destinationId: destination.id, token: value })
      .onConflictDoUpdate({
        target: [tokens.activityId, tokens.destinationId],
        set: { token: value, updatedAt: now },
      });
    return row;
  });
  if (value === null) return;
  const ended = activity.state === 'ended';
  const changed =
    ended || activity.pushAt.getTime() > activity.startedAt.getTime();
  if (!changed) return;
  if (
    !ended &&
    !(await glanceCapabilityInEffect(activity.appId, 'live-activity'))
  ) {
    return;
  }
  // Read after the wait for the lock: notifications turned off meanwhile
  // mean no catch-up either.
  const current = await db.query.notificationDestinations.findFirst({
    where: { id: destination.id },
    columns: {
      enabled: true,
      apnsEnvironment: true,
      apnsTopic: true,
      onlyAppId: true,
    },
  });
  const environment = current?.apnsEnvironment;
  if (!current?.enabled || !environment) return;
  if (current.onlyAppId && current.onlyAppId !== activity.appId) return;
  const encoded = encodeLiveActivityPayload(
    liveActivityPayload(ended ? 'end' : 'update', pushState(activity), {
      now: pushTime(activity, now),
    }),
  );
  if (!encoded.fits) return;
  await fanOut(
    { kind: 'update', activityId },
    [
      {
        token: value,
        environment,
        topic: current.apnsTopic,
        destinationId: destination.id,
      },
    ],
    encoded.body,
    deps,
  );
}
