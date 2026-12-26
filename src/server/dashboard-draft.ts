/**
 * The shape of a layout draft, checked the same way for the Web UI's editor
 * and the public DashboardService before `saveDashboardDraft` sees it.
 */
import { z } from 'zod';
import { dashboardWidgetKey } from '~/lib/dashboard-widget';
import { idListSchema, idSchema } from './validation';

const layoutItemSchema = z.object({
  id: idSchema,
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});

const layoutSchema = z.array(layoutItemSchema).max(1000);

export const dashboardDraftSchema = z
  .object({
    dashboardId: idSchema,
    expectedRevision: z.number().int().nonnegative(),
    removedWidgetIds: idListSchema.refine(
      (ids) => new Set(ids).size === ids.length,
      'Dashboard draft contains duplicate removals.',
    ),
    widgets: z
      .array(
        z.object({
          id: idSchema,
          appId: idSchema,
          widgetId: idSchema,
        }),
      )
      .max(1000)
      .refine(
        (widgets) =>
          new Set(widgets.map((widget) => widget.id)).size === widgets.length,
        'Dashboard draft contains duplicate client ids.',
      )
      .refine(
        (widgets) =>
          new Set(widgets.map(dashboardWidgetKey)).size === widgets.length,
        'Dashboard draft contains duplicate widgets.',
      ),
    layouts: z.object({
      desktop: layoutSchema,
      tablet: layoutSchema,
      mobile: layoutSchema,
    }),
  })
  .refine((draft) => {
    const retainedIds = new Set(draft.widgets.map((widget) => widget.id));
    return draft.removedWidgetIds.every((id) => !retainedIds.has(id));
  }, 'A dashboard widget cannot be retained and removed in the same draft.');
