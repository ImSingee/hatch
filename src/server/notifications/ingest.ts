/**
 * Accept a notification, resolve routing and enqueue one delivery per
 * destination in the same transaction, then wake the dispatcher.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { ulid } from 'ulid';
import { db, schema, type TX } from '~/db';
import type { NotificationKindDeclaration } from '~/db/schema';
import { publishPlatformEvent } from '~server/platform-events';
import type { NotificationPush } from './contract';
import { wakeNotificationDispatcher } from './dispatcher';

export type NotificationSource =
  | { type: 'app'; appId: string; name: string }
  /** `agentSessionId`: the chat of the Run that sent it; answers go back there. */
  | {
      type: 'channel';
      channelId: string;
      name: string;
      agentSessionId?: string;
    }
  | { type: 'platform'; name: string; agentSessionId?: string }
  | { type: 'user'; userId: string; name: string };

/** `deliveries` counts the deliveries queued now; 0 for a duplicate. */
export type IngestResult = {
  id: string;
  deduplicated: boolean;
  deliveries: number;
};

export function newNotificationId(): string {
  return ulid().toLowerCase();
}

type RoutableDestination = {
  id: string;
  type: 'device' | 'webhook' | 'app';
  name: string;
  appId: string | null;
  /** A device made for one App hears only from that App. */
  onlyAppId: string | null;
};

type Targets = Map<
  string,
  { destination: RoutableDestination; routeIds: string[] }
>;

/** An explicit recipient that replaces routing for one notification. */
export type NotificationTarget = { type: 'group' | 'destination'; id: string };

const routableColumns = {
  id: true,
  type: true,
  name: true,
  appId: true,
  onlyAppId: true,
} as const;

/**
 * Whether a destination may get this source's notifications. Checked for
 * every send, whatever chose the destination: nothing else keeps other
 * sources off a device made for one App.
 */
function accepts(
  destination: RoutableDestination,
  source: NotificationSource,
): boolean {
  if (destination.onlyAppId !== null) {
    return source.type === 'app' && source.appId === destination.onlyAppId;
  }
  // The most direct feedback loop.
  return !(
    destination.type === 'app' &&
    source.type === 'app' &&
    destination.appId === source.appId
  );
}

/**
 * The enabled destinations of an explicit target: the destination itself, or
 * every member of the group. Deliveries record no routes. A test send goes to
 * whichever destination it names.
 */
async function resolveTargetDestinations(
  tx: TX,
  source: NotificationSource,
  target: NotificationTarget,
  test: boolean,
): Promise<Targets> {
  const ids =
    target.type === 'destination'
      ? [target.id]
      : (
          await tx
            .select({
              destinationId: schema.notificationGroupMembers.destinationId,
            })
            .from(schema.notificationGroupMembers)
            .where(eq(schema.notificationGroupMembers.groupId, target.id))
        ).map((member) => member.destinationId);
  if (ids.length === 0) return new Map();
  const destinations = await tx.query.notificationDestinations.findMany({
    where: { id: { in: ids }, enabled: true },
    columns: routableColumns,
  });
  return new Map(
    destinations
      .filter((destination) => test || accepts(destination, source))
      .map((destination) => [destination.id, { destination, routeIds: [] }]),
  );
}

/**
 * Destinations for one notification, keyed by destination id with the route
 * ids that selected it. Disabled routes and destinations never match, and an
 * App never receives its own notifications. Devices made for the source App
 * are always included, without a route.
 */
export async function resolveRoutedDestinations(
  tx: TX,
  source: NotificationSource,
  kind: string,
): Promise<Targets> {
  const result: Targets = new Map();
  // Platform and user notifications always name their recipient.
  if (source.type === 'platform' || source.type === 'user') return result;

  if (source.type === 'app') {
    // What a test App sends stays in the history; see apps/test-apps.ts.
    const app = await tx.query.apps.findFirst({
      where: { id: source.appId },
      columns: { testSourceAppId: true },
    });
    if (app?.testSourceAppId) return result;
    const own = await tx.query.notificationDestinations.findMany({
      where: { onlyAppId: source.appId, enabled: true },
      columns: routableColumns,
    });
    for (const destination of own) {
      result.set(destination.id, { destination, routeIds: [] });
    }
  }

  const routes = (
    await tx.query.notificationRoutes.findMany({
      where: { enabled: true },
    })
  ).filter((route) => {
    if (route.kind !== null && route.kind !== kind) return false;
    if (route.sourceType === 'any') return true;
    if (route.sourceType !== source.type) return false;
    if (source.type === 'app') {
      return route.appId === null || route.appId === source.appId;
    }
    return route.channelId === null || route.channelId === source.channelId;
  });
  if (routes.length === 0) return result;

  const groupIds = [
    ...new Set(
      routes.flatMap((route) =>
        route.targetGroupId ? [route.targetGroupId] : [],
      ),
    ),
  ];
  const members =
    groupIds.length === 0
      ? []
      : await tx
          .select({
            groupId: schema.notificationGroupMembers.groupId,
            destinationId: schema.notificationGroupMembers.destinationId,
          })
          .from(schema.notificationGroupMembers)
          .where(inArray(schema.notificationGroupMembers.groupId, groupIds));

  const routeIdsByDestination = new Map<string, Set<string>>();
  const addTarget = (destinationId: string, routeId: string) => {
    const set = routeIdsByDestination.get(destinationId) ?? new Set();
    set.add(routeId);
    routeIdsByDestination.set(destinationId, set);
  };
  for (const route of routes) {
    if (route.targetDestinationId) {
      addTarget(route.targetDestinationId, route.id);
      continue;
    }
    for (const member of members) {
      if (member.groupId === route.targetGroupId) {
        addTarget(member.destinationId, route.id);
      }
    }
  }
  if (routeIdsByDestination.size === 0) return result;

  const destinations = await tx.query.notificationDestinations.findMany({
    where: { id: { in: [...routeIdsByDestination.keys()] }, enabled: true },
    columns: routableColumns,
  });
  for (const destination of destinations) {
    if (!accepts(destination, source)) continue;
    result.set(destination.id, {
      destination,
      routeIds: [...(routeIdsByDestination.get(destination.id) ?? [])].sort(),
    });
  }
  return result;
}

async function findDuplicate(
  tx: TX,
  source: NotificationSource,
  dedupeKey: string,
): Promise<string | null> {
  const existing = await tx.query.notifications.findFirst({
    where:
      source.type === 'app'
        ? { appId: source.appId, dedupeKey }
        : source.type === 'user'
          ? { userId: source.userId, dedupeKey }
          : source.type === 'channel'
            ? { channelId: source.channelId, dedupeKey }
            : { sourceType: 'platform', dedupeKey },
    columns: { id: true },
  });
  return existing?.id ?? null;
}

/**
 * Persist one notification and its deliveries. `target` replaces routing with
 * an explicit group or destination; platform and user sources require one.
 * `test` lets a test send reach a device made for one App.
 */
export async function ingestNotification(args: {
  source: NotificationSource;
  kind: NotificationKindDeclaration;
  push: NotificationPush;
  target?: NotificationTarget;
  test?: boolean;
}): Promise<IngestResult> {
  const { source, kind, push } = args;
  const askedBy =
    source.type === 'platform' || source.type === 'channel'
      ? (source.agentSessionId ?? null)
      : null;
  const id = newNotificationId();
  const now = new Date();

  const outcome = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(schema.notifications)
      .values({
        id,
        sourceType: source.type,
        appId: source.type === 'app' ? source.appId : null,
        channelId: source.type === 'channel' ? source.channelId : null,
        userId: source.type === 'user' ? source.userId : null,
        agentSessionId: askedBy,
        agentAsked: askedBy !== null,
        sourceName: source.name,
        kind: kind.kind,
        kindName: kind.name,
        format: push.format,
        title: push.title,
        body: push.body,
        summary: push.summary,
        markdown: push.markdown,
        content: push.content,
        url: push.url,
        autoOpenUrl: push.autoOpenUrl,
        priority: push.priority,
        data: push.data,
        reply: push.reply,
        dedupeKey: push.dedupeKey,
        occurredAt: push.occurredAt ? new Date(push.occurredAt) : now,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: schema.notifications.id });
    if (inserted.length === 0) {
      const duplicate = push.dedupeKey
        ? await findDuplicate(tx, source, push.dedupeKey)
        : null;
      if (!duplicate) throw new Error('Notification insert conflicted.');
      return { id: duplicate, deduplicated: true, deliveries: 0 };
    }

    const targets = args.target
      ? await resolveTargetDestinations(
          tx,
          source,
          args.target,
          args.test === true,
        )
      : await resolveRoutedDestinations(tx, source, kind.kind);
    if (targets.size > 0) {
      await tx.insert(schema.notificationDeliveries).values(
        [...targets.values()].map(({ destination, routeIds }) => ({
          notificationId: id,
          destinationId: destination.id,
          destinationType: destination.type,
          destinationName: destination.name,
          routeIds,
          nextAttemptAt: now,
        })),
      );
    }
    return { id, deduplicated: false, deliveries: targets.size };
  });

  if (!outcome.deduplicated) {
    publishPlatformEvent({
      type: 'notification.created',
      notificationId: outcome.id,
    });
    if (outcome.deliveries > 0) wakeNotificationDispatcher();
  }
  return outcome;
}

/** Re-queue a failed delivery for an immediate fresh attempt series. */
export async function requeueDelivery(deliveryId: string): Promise<boolean> {
  const updated = await db
    .update(schema.notificationDeliveries)
    .set({
      status: 'pending',
      attempts: 0,
      nextAttemptAt: new Date(),
      leaseExpiresAt: null,
      completedAt: null,
      lastError: null,
      httpStatus: null,
    })
    .where(
      and(
        eq(schema.notificationDeliveries.id, deliveryId),
        eq(schema.notificationDeliveries.status, 'failed'),
      ),
    )
    .returning({
      id: schema.notificationDeliveries.id,
      notificationId: schema.notificationDeliveries.notificationId,
    });
  const row = updated[0];
  if (!row) return false;
  publishPlatformEvent({
    type: 'notification.delivery.updated',
    notificationId: row.notificationId,
    deliveryId: row.id,
  });
  wakeNotificationDispatcher();
  return true;
}

/** Re-queue a failed delivery of an answer for a fresh attempt series. */
export async function requeueResponseDelivery(
  deliveryId: string,
): Promise<boolean> {
  const deliveries = schema.notificationResponseDeliveries;
  const updated = await db
    .update(deliveries)
    .set({
      status: 'pending',
      attempts: 0,
      nextAttemptAt: new Date(),
      leaseExpiresAt: null,
      completedAt: null,
      lastError: null,
      httpStatus: null,
    })
    .where(and(eq(deliveries.id, deliveryId), eq(deliveries.status, 'failed')))
    .returning({
      id: deliveries.id,
      notificationId: deliveries.notificationId,
    });
  const row = updated[0];
  if (!row) return false;
  publishPlatformEvent({
    type: 'notification.delivery.updated',
    notificationId: row.notificationId,
    deliveryId: row.id,
  });
  wakeNotificationDispatcher();
  return true;
}
