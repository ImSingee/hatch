/**
 * Public RPCs of an App's glance surfaces: its stored widget layouts, its
 * menu bar item and its Live Activities. Every valid credential may call
 * them. The App's own backend changes them through the signed App runtime API
 * instead.
 */
import type { ConnectRouter } from '@connectrpc/connect';
import type { JsonObject } from '@bufbuild/protobuf';
import { db } from '~/db';
import {
  endLiveActivityAsOperator,
  listGlanceWidgets,
  listLiveActivities,
  listMenuBarItems,
  type GlanceDelivery,
  type LiveActivityView,
} from '~server/glance/service';
import { AppService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/app_pb';
import { publicApiError, publicError } from './errors';

async function appId(idOrSlug: string): Promise<string> {
  const lookup = (where: { id: string } | { slug: string }) =>
    db.query.apps.findFirst({ where, columns: { id: true } });
  const row =
    (await lookup({ id: idOrSlug })) ?? (await lookup({ slug: idOrSlug }));
  if (!row) throw publicApiError('NOT_FOUND');
  return row.id;
}

const none = <T>(value: T | null) => value ?? undefined;

export function liveActivityMessage(view: LiveActivityView) {
  return {
    id: view.id,
    key: none(view.key),
    state: view.state,
    document: view.document as unknown as JsonObject,
    staleAt: none(view.staleAt),
    relevance: none(view.relevance),
    dismissAt: none(view.dismissAt),
    startedAt: view.startedAt,
    updatedAt: view.updatedAt,
    endedAt: none(view.endedAt),
    pushAt: view.pushAt,
  };
}

export function glanceDeliveryMessage(delivery: GlanceDelivery) {
  return {
    iosDevices: delivery.ios.devices,
    iosSent: delivery.ios.sent,
    iosFailed: delivery.ios.failed,
    android: delivery.android,
  };
}

export function registerAppGlanceApi(router: ConnectRouter): void {
  router.rpc(AppService.method.listAppGlanceWidgets, async (input) => {
    try {
      const id = await appId(input.id);
      const page = await listGlanceWidgets(id, {
        limit: input.limit,
        cursor: input.cursor,
      });
      return {
        appId: id,
        widgets: page.widgets.map((widget) => ({
          widgetId: widget.widgetId,
          document: widget.document as unknown as JsonObject,
          updatedAt: widget.updatedAt,
        })),
        nextCursor: none(page.nextCursor),
      };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.listMenuBarItems, async (input) => {
    try {
      const items = await listMenuBarItems(
        input.id === undefined ? {} : { appId: await appId(input.id) },
      );
      return {
        items: items.map((item) => ({
          ...item,
          document: item.document as unknown as JsonObject,
        })),
      };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.listAppLiveActivities, async (input) => {
    try {
      const page = await listLiveActivities(await appId(input.id), {
        state: input.state as 'active' | 'ended' | undefined,
        limit: input.limit,
        cursor: input.cursor,
      });
      return {
        activities: page.activities.map(liveActivityMessage),
        nextCursor: none(page.nextCursor),
      };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.endAppLiveActivity, async (input) => {
    try {
      const result = await endLiveActivityAsOperator(
        await appId(input.id),
        input.activityId,
      );
      return {
        activity: liveActivityMessage(result.activity),
        delivery: glanceDeliveryMessage(result.delivery),
      };
    } catch (error) {
      throw publicError(error);
    }
  });
}
