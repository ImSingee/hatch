import { AppError } from '~server/errors';

/** A draft holds widgets no App offers any more. */
export class DashboardWidgetsUnavailableError extends AppError {
  /** Their ids, as the draft names them. */
  readonly widgetIds: string[];

  constructor(widgets: { id: string; appId: string; widgetId: string }[]) {
    const names = widgets
      .map(({ id, appId, widgetId }) => `${id} (${widgetId} of App ${appId})`)
      .join(', ');
    super(
      `No longer available: ${names}. Leave out what is named here and save again.`,
      409,
      { code: 'dashboard.widgetUnavailable' },
    );
    this.widgetIds = widgets.map((widget) => widget.id);
  }
}
