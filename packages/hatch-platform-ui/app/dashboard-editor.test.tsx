/**
 * Editing a dashboard's widgets in the built-in bundle (`main.tsx`), on an
 * instance stubbed here that keeps one dashboard: what is sent, that an
 * unsaved draft outlives the editor's page, and what the editor makes of a
 * conflict and of a save whose answer was lost.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

type Place = { id: string; x: number; y: number; w: number; h: number };
type Layouts = Record<'desktop' | 'tablet' | 'mobile', Place[]>;
type Save = {
  dashboardId: string;
  expectedRevision: number;
  widgets: { id: string; appId: string; widgetId: string }[];
  removedPlacementIds: string[];
  layouts: Layouts;
};

const app = (id: string, name: string) => ({
  id,
  name,
  slug: id,
  status: 'active',
});
const APPS = [
  app('beds', 'Beds'),
  app('water', 'Water'),
  app('notes', 'Notes'),
];
/** `harvest` takes two sizes, the others any. */
const OFFERED = [
  offered('beds', 'today', 'Today'),
  offered('beds', 'harvest', 'Harvest', [
    { w: 3, h: 2 },
    { w: 6, h: 2 },
  ]),
  offered('water', 'tank', 'Tank'),
];
function offered(
  appId: string,
  widgetId: string,
  name: string,
  supportedSizes: { w: number; h: number }[] = [],
) {
  return {
    appId,
    appSlug: appId,
    appName: APPS.find((entry) => entry.id === appId)?.name,
    widgetId,
    name,
    defaultSize: { w: 3, h: 2 },
    supportedSizes,
    runtime: 'native',
  };
}

/** How the instance names an error of its own (`PublicError`), and the
 * widgets it is about. */
const refusal = (code: string, widgetIds?: string[]) => ({
  code: 'aborted',
  message: 'Refused.',
  details: [
    {
      type: 'hatch.platform.v1.PublicError',
      value: '',
      debug: { code, httpStatus: 409 },
    },
    ...(widgetIds
      ? [
          {
            type: 'hatch.platform.v1.DashboardWidgetsUnavailable',
            value: '',
            debug: { widgetIds },
          },
        ]
      : []),
  ],
});

function instance() {
  const row = (w: number): Place[] => [
    { id: 'p1', x: 0, y: 0, w, h: 2 },
    { id: 'p2', x: w, y: 0, w, h: 2 },
  ];
  const state = {
    revision: 4,
    widgets: [
      { id: 'p1', ...OFFERED[0] },
      { id: 'p2', ...OFFERED[1] },
    ],
    layouts: { desktop: row(3), tablet: row(3), mobile: row(2) } as Layouts,
    saves: [] as Save[],
    /** The ids of widgets no App offers any more. */
    gone: [] as string[],
    /** The ids of widgets only `ListAvailableWidgets` leaves out. */
    unlisted: [] as string[],
    /** `GetDashboard` fails. */
    unreadable: false,
    /** What happens to a save: the answer is lost before or after it. */
    save: 'answer' as 'answer' | 'lostAfter' | 'lostBefore',
    /** How late a save is answered. */
    saveDelay: 0,
  };
  // `harvest` is 3 wide at least; on a phone it is under the other.
  state.layouts.mobile = [
    { id: 'p1', x: 0, y: 0, w: 4, h: 2 },
    { id: 'p2', x: 0, y: 2, w: 3, h: 2 },
  ];
  const summary = {
    id: 'd1',
    name: 'Garden',
    pinned: true,
    autoRefreshSeconds: 0,
  };
  const offeredNow = (widget: { widgetId: string }) =>
    !state.gone.includes(widget.widgetId);
  const detail = () => ({
    detail: {
      dashboard: summary,
      // Like the instance, without the widgets that are gone.
      widgets: state.widgets.filter(offeredNow),
      layouts: state.layouts,
      revision: state.revision,
    },
  });
  const lost: StubResponse = { status: 503, body: { code: 'unavailable' } };
  const save = (request: Save): StubResponse => {
    state.saves.push(request);
    if (state.save === 'lostBefore') return lost;
    if (request.expectedRevision !== state.revision)
      return {
        status: 409,
        body: refusal('DASHBOARD_CHANGED'),
      };
    const gone = request.widgets.filter((entry) => !offeredNow(entry));
    if (gone.length > 0)
      return {
        status: 409,
        body: refusal(
          'DASHBOARD_WIDGET_UNAVAILABLE',
          gone.map((entry) => entry.id),
        ),
      };
    // The instance gives an added widget an id of its own.
    const idOf = (id: string) => (id.startsWith('new-') ? `made-${id}` : id);
    state.widgets = request.widgets.flatMap((entry) => {
      const widget = OFFERED.find(
        (one) => one.appId === entry.appId && one.widgetId === entry.widgetId,
      );
      return widget ? [{ id: idOf(entry.id), ...widget }] : [];
    });
    const named = (places: Place[]) =>
      places.map((place) => ({ ...place, id: idOf(place.id) }));
    state.layouts = {
      desktop: named(request.layouts.desktop),
      tablet: named(request.layouts.tablet),
      mobile: named(request.layouts.mobile),
    };
    state.revision += 1;
    return state.save === 'lostAfter' ? lost : { body: detail() };
  };
  const rpc = (method: string, body: unknown): StubResponse => {
    switch (method) {
      case 'ListDashboards':
        return { body: { dashboards: [summary] } };
      case 'GetDashboard':
        return state.unreadable ? lost : { body: detail() };
      case 'ListAvailableWidgets':
        return {
          body: {
            widgets: OFFERED.filter(
              (widget) =>
                offeredNow(widget) && !state.unlisted.includes(widget.widgetId),
            ),
          },
        };
      case 'SaveDashboardLayout':
        return { ...save(body as Save), delay: state.saveDelay };
      case 'ListApps':
        return { body: { resources: APPS } };
      case 'ListPins':
        return { body: { appPins: [] } };
      case 'ListSessions':
        return { body: { sessions: [] } };
      default:
        return { status: 404, body: { code: 'not_found' } };
    }
  };
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse =>
      rpc(
        /\/(\w+)$/.exec(request.url)?.[1] ?? '',
        JSON.parse(request.body ?? '{}'),
      ),
    [`GET ${ORIGIN}/*`]: (): StubResponse => ({ status: 404, body: '' }),
  };
  return { state, network };
}

async function openEditor(
  network: OpenOptions['network'],
  screen: Partial<OpenOptions> = {},
): Promise<App> {
  const app = await open('./main.tsx', {
    platform: 'macos',
    // Wide enough for the desktop layout beside the sidebar.
    width: 1500,
    height: 900,
    ...screen,
    network,
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Test host', version: '1.2.0', platform: 'macos' },
          capabilities: ['links'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery Example', email: null },
        },
        'hatch.host.session.expired': null,
      },
    },
  });
  await app.waitFor('text:Today');
  await edit(app);
  return app;
}

async function edit(app: App) {
  await app.press('label:Garden');
  await app.press('text:Edit widgets');
  await app.waitFor('label:Options for Today');
  await arrived(app);
}

/** The Desk and its menu have made way for the editor. */
const arrived = (app: App) =>
  app.waitUntil(
    () => !app.shows('text:Edit widgets') && !app.shows('text:Pinned Apps'),
  );

/** Picks `items` one inside the other from the menu of `widget`. */
async function choose(app: App, widget: string, ...items: string[]) {
  await app.press(`label:Options for ${widget}`);
  for (const item of items) await app.press(`text:${item}`);
  // The items of a menu inside another stand in for its own, so the last one
  // pressed tells when the menu, which covers the page, is gone.
  await app.waitUntil(() => !app.shows(`text:${items.at(-1)}`));
}

const place = (layout: Place[], id: string) => {
  const { x, y, w, h } = layout.find((entry) => entry.id === id) as Place;
  return [x, y, w, h];
};

test('adds, moves, sizes and removes widgets, and saves it as one change', async () => {
  const { state, network } = instance();
  const app = await openEditor(network);
  await app.press('text:Add widgets');
  await app.waitFor('text:Apps without a widget');
  await app.press('text:Add');
  await app.waitUntil(() => !app.shows('text:Add'));
  await app.keyboard.press('escape');
  await app.waitFor('label:Options for Tank');
  // Past the one next to it, which moves into its place.
  await choose(app, 'Today', 'Move right');
  await app.waitFor('text:Beds · 3 × 2');
  await choose(app, 'Today', 'Size', 'Taller');
  await app.waitFor('text:Beds · 3 × 3');
  await choose(app, 'Harvest', 'Remove');
  expect(state.saves).toHaveLength(0);
  const before = state.layouts;
  await app.press('text:Done');
  await app.waitUntil(() => !app.shows('text:Done'));

  expect(state.saves).toHaveLength(1);
  const [save] = state.saves;
  expect(save.expectedRevision).toBe(4);
  expect(save.widgets.map((entry) => entry.widgetId)).toEqual([
    'today',
    'tank',
  ]);
  expect(save.removedPlacementIds).toEqual(['p2']);
  const added = save.widgets[1].id;
  for (const layout of Object.values(save.layouts))
    expect(layout.map((entry) => entry.id).sort()).toEqual(
      ['p1', added].sort(),
    );
  expect(place(save.layouts.desktop, 'p1')[3]).toBe(3);
  // The layouts that were not on show keep their places.
  expect(place(save.layouts.tablet, 'p1')).toEqual(place(before.tablet, 'p1'));
  expect(place(save.layouts.mobile, 'p1')).toEqual(place(before.mobile, 'p1'));
  // The Desk shows it as saved, and nothing is left to save.
  await app.waitFor('text:Tank');
  expect(app.shows('text:Harvest')).toBe(false);
  expect(app.shows('text:Unsaved changes to this dashboard')).toBe(false);
});

test('moves a widget with the arrow keys, and offers it its own sizes only', async () => {
  const { state, network } = instance();
  const app = await openEditor(network);
  // The section, the page's four buttons, the layouts, then the widgets.
  for (let step = 0; step < 9; step += 1) await app.keyboard.press('tab');
  await app.keyboard.press('left');
  await app.keyboard.press('left');
  // In the menu, they go through its entries instead.
  await app.keyboard.press('enter');
  await app.waitFor('text:Move left');
  await app.keyboard.press('down');
  await app.keyboard.press('escape');
  await app.waitUntil(() => !app.shows('text:Move left'));
  await choose(app, 'Harvest', 'Size', '6 × 2');
  await app.waitFor('text:Beds · 6 × 2');
  await app.press('text:Done');
  await app.waitUntil(() => state.saves.length === 1);
  const { desktop } = state.saves[0].layouts;
  expect(place(desktop, 'p2')).toEqual([1, 0, 6, 2]);
  expect(place(desktop, 'p1')).toEqual([0, 2, 3, 2]);
});

test('drags a card to another place, and its corner to another size', async () => {
  const { state, network } = instance();
  const app = await openEditor(network);
  const card = 'text:Beds · 3 × 2 >> nth=0';
  const at = () => {
    const box = app.layout('label:Options for Today');
    return { x: box?.x ?? 0, y: box?.y ?? 0 };
  };
  const start = at();
  // Both are three columns wide: past half of the one beside it.
  await app.dragAndHold(card, { x: 400 });
  expect(at().x).toBeGreaterThan(start.x);
  expect(state.saves).toEqual([]);
  await app.keyboard.press('escape');
  await app.drop();
  expect(at()).toEqual(start);
  await app.drag(card, { x: 400, y: 0 });
  expect(at().x).toBeGreaterThan(start.x);
  await app.drag('id:size-p1', { x: 100, y: 96 });
  await app.waitFor('text:Beds · 4 × 3');
  await app.dragAndHold('id:size-p1', { x: 200, y: 0 });
  await app.waitFor('text:Beds · 6 × 3');
  await app.keyboard.press('escape');
  await app.waitFor('text:Beds · 4 × 3');
  await app.drop();
  await app.press('text:Done');
  await app.waitUntil(() => state.saves.length === 1);
  const { desktop, tablet } = state.saves[0].layouts;
  expect(place(desktop, 'p1')).toEqual([4, 0, 4, 3]);
  expect(place(desktop, 'p2')).toEqual([3, 3, 3, 2]);
  expect(place(tablet, 'p1')).toEqual([0, 0, 3, 2]);
});

test('keeps an unsaved draft when the editor is left, until it is discarded', async () => {
  const { state, network } = instance();
  const app = await openEditor(network);
  await choose(app, 'Harvest', 'Remove');
  await app.press('label:Back');
  await app.waitFor('text:Unsaved changes to this dashboard');
  // The Desk still shows what is saved.
  expect(app.shows('text:Harvest')).toBe(true);
  await app.press('text:Continue editing');
  await app.waitFor('label:Options for Today');
  expect(app.shows('label:Options for Harvest')).toBe(false);
  await app.press('label:Back');
  await app.press('text:Discard');
  await app.waitUntil(
    () => !app.shows('text:Unsaved changes to this dashboard'),
  );
  await edit(app);
  expect(app.shows('label:Options for Harvest')).toBe(true);
  // Left as it was, it leaves nothing behind.
  await app.press('label:Back');
  await app.waitUntil(() => !app.shows('label:Options for Harvest'));
  expect(app.shows('text:Unsaved changes to this dashboard')).toBe(false);
  expect(state.saves).toHaveLength(0);
});

test('keeps an editor that was opened again while it saved', async () => {
  const { state, network } = instance();
  const app = await openEditor(network);
  await choose(app, 'Harvest', 'Remove');
  state.saveDelay = 1500;
  await app.press('text:Done');
  await app.press('label:Back');
  await app.press('text:Continue editing');
  await app.waitFor('label:Options for Today');
  expect(app.enabled('text:Cancel')).toBe(false);
  await app.waitUntil(() => app.enabled('text:Cancel'));
  await choose(app, 'Today', 'Move right');
  await app.press('label:Back');
  await app.waitFor('text:Unsaved changes to this dashboard');
  await app.press('text:Discard');
  // Saved after its page was left, and changed elsewhere since: the next
  // edit starts from what there is now.
  await edit(app);
  await choose(app, 'Today', 'Move right');
  await app.press('text:Done');
  await app.press('label:Back');
  await app.waitFor('text:Unsaved changes to this dashboard');
  await app.waitUntil(
    () => !app.shows('text:Unsaved changes to this dashboard'),
  );
  // Without a refresh of the Desk.
  state.revision += 1;
  state.saveDelay = 0;
  await edit(app);
  await choose(app, 'Today', 'Move right');
  await app.press('text:Done');
  await app.waitUntil(() => !app.shows('text:Done'));
  expect(state.saves.map((entry) => entry.expectedRevision)).toEqual([4, 5, 7]);
});

test('does not save over a change made elsewhere', async () => {
  const { state, network } = instance();
  const app = await openEditor(network);
  await choose(app, 'Harvest', 'Remove');
  state.revision += 1;
  await app.press('text:Done');
  await app.waitFor('text:This dashboard changed elsewhere');
  expect(app.enabled('text:Done')).toBe(false);
  await app.press('text:Load new version');
  await app.waitFor('label:Options for Harvest');
  await choose(app, 'Harvest', 'Remove');
  await app.press('text:Done');
  await app.waitUntil(() => !app.shows('text:Done'));
  expect(state.saves.map((save) => save.expectedRevision)).toEqual([4, 5]);
  expect(state.widgets.map((widget) => widget.id)).toEqual(['p1']);
});

test('keeps the draft when a widget is no longer offered, and saves it without', async () => {
  const { state, network } = instance();
  const app = await openEditor(network);
  await app.press('text:Add widgets');
  await app.waitFor('text:Add');
  await app.press('text:Add');
  await app.keyboard.press('escape');
  await choose(app, 'Today', 'Size', 'Taller');
  state.gone = ['harvest', 'tank'];
  // An App being deployed is not in the list, and its widgets can be saved.
  state.unlisted = ['today'];
  await app.press('text:Done');
  await app.waitFor('text:Some widgets are no longer available');
  expect(app.shows('text:This dashboard changed elsewhere')).toBe(false);
  // One the dashboard had, and one added here.
  expect(app.count('text:No longer available')).toBe(2);
  await choose(app, 'Harvest', 'Remove');
  // The mark outlives the page, as the draft does.
  await app.press('label:Back');
  await app.press('text:Continue editing');
  await app.waitFor('text:Some widgets are no longer available');
  expect(app.count('text:No longer available')).toBe(1);
  await choose(app, 'Tank', 'Remove');
  expect(app.shows('text:Some widgets are no longer available')).toBe(false);
  await app.press('text:Done');
  await app.waitUntil(() => !app.shows('text:Done'));
  const save = state.saves[1];
  expect(save.expectedRevision).toBe(4);
  expect(save.widgets.map((entry) => entry.id)).toEqual(['p1']);
  expect(save.removedPlacementIds).toEqual(['p2']);
  expect(place(save.layouts.desktop, 'p1')[3]).toBe(3);
});

test('starts from the dashboard as it is, not as the Desk last read it', async () => {
  const { state, network } = instance();
  const app = await openEditor(network);
  await app.press('label:Back');
  await app.waitUntil(() => !app.shows('label:Options for Harvest'));
  state.revision += 1;
  state.widgets = [state.widgets[0]];
  await edit(app);
  expect(app.shows('label:Options for Harvest')).toBe(false);
  await choose(app, 'Today', 'Size', 'Taller');
  await app.press('text:Done');
  await app.waitUntil(() => !app.shows('text:Done'));
  expect(state.saves.map((entry) => entry.expectedRevision)).toEqual([5]);

  // One that cannot be read is not edited from the copy there is.
  state.unreadable = true;
  await app.press('label:Garden');
  await app.press('text:Edit widgets');
  await app.waitFor('text:Try again');
  expect(app.shows('label:Options for Today')).toBe(false);
  state.unreadable = false;
  await app.press('text:Try again');
  await app.waitFor('label:Options for Today');
});

test('finds out that a save whose answer was lost went through', async () => {
  const { state, network } = instance();
  const app = await openEditor(network);
  await app.press('text:Add widgets');
  await app.waitFor('text:Add');
  await app.press('text:Add');
  await app.keyboard.press('escape');
  state.save = 'lostAfter';
  await app.press('text:Done');
  // Saved, with another id for the added widget: the editor is over.
  await app.waitUntil(() => !app.shows('text:Done'));
  await app.waitFor('text:Tank');
  expect(app.shows('text:Unsaved changes to this dashboard')).toBe(false);
  expect(state.saves).toHaveLength(1);
});

test('locks a draft that may still be saved, until it is known not to be', async () => {
  const { state, network } = instance();
  const app = await openEditor(network);
  await choose(app, 'Harvest', 'Remove');
  state.save = 'lostBefore';
  await app.press('text:Done');
  await app.waitFor('text:Not known whether your changes were saved');
  expect(app.enabled('text:Done')).toBe(false);
  expect(app.enabled('text:Cancel')).toBe(false);
  await app.press('text:Check again');
  await app.waitUntil(() => app.enabled('text:Done'));
  expect(app.shows('label:Options for Harvest')).toBe(false);
  state.save = 'answer';
  await app.press('text:Done');
  await app.waitUntil(() => !app.shows('text:Done'));
  expect(state.widgets.map((widget) => widget.id)).toEqual(['p1']);
});

for (const platform of ['ios', 'android'] as const)
  test(`edits the layout of a phone on ${platform}`, async () => {
    const { state, network } = instance();
    const app = await openEditor(network, {
      platform,
      width: 390,
      height: 844,
    });
    const lies = () => app.layout('label:Options for Today')?.y ?? 0;
    const start = lies();
    // On the card a finger scrolls the page.
    await app.drag('text:Beds · 4 × 2', { y: 150 }, { hold: 700 });
    expect(lies()).toBe(start);
    await app.dragAndHold('id:move-p1', { y: 150 });
    expect(lies()).toBeGreaterThan(start);
    await app.drop();
    expect(lies()).toBeGreaterThan(start);
    await app.drag('id:move-p1', { y: -200 });
    expect(lies()).toBe(start);
    await choose(app, 'Today', 'Size', 'Narrower');
    await choose(app, 'Harvest', 'Move up');
    await app.press('text:Done');
    await app.waitUntil(() => state.saves.length === 1);
    const { desktop, mobile } = state.saves[0].layouts;
    expect(place(mobile, 'p2')).toEqual([0, 0, 3, 2]);
    expect(place(mobile, 'p1')).toEqual([0, 2, 3, 2]);
    expect(place(desktop, 'p1')).toEqual([0, 0, 3, 2]);
  });
