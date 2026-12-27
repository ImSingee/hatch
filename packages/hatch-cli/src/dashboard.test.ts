import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRouterTransport } from '@connectrpc/connect';
import { describe, expect, it, vi } from 'vitest';
import {
  DashboardService,
  type SaveDashboardLayoutRequest,
} from '../../hatch-platform-api/gen/hatch/platform/v1/dashboard_pb';
import { cliClient } from './client';
import {
  parseDashboardCommand,
  parseLayoutFile,
  runDashboard,
} from './dashboard';

const command = (...args: string[]) => parseDashboardCommand(args, 0).command;
const rejected = (...args: string[]) => {
  try {
    parseDashboardCommand(args, 0);
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return 'accepted';
};

describe('dashboard command arguments', () => {
  it('maps each command to one explicit operation', () => {
    expect(command('dashboard', 'list')).toEqual({
      kind: 'list',
      page: { limit: 0, cursor: undefined },
    });
    expect(
      command('dashboard', 'list', '--limit', '1', '--cursor', '1'),
    ).toEqual({ kind: 'list', page: { limit: 1, cursor: '1' } });
    expect(command('dashboard', 'get', 'd1')).toEqual({
      kind: 'get',
      id: 'd1',
    });
    expect(command('dashboard', 'create', '--name', ' Ops ')).toEqual({
      kind: 'create',
      name: 'Ops',
      description: undefined,
    });
    expect(command('dashboard', 'delete', 'd1', '--yes')).toEqual({
      kind: 'delete',
      id: 'd1',
    });
    expect(command('dashboard', 'widget', 'available')).toEqual({
      kind: 'widget-available',
      page: { limit: 0, cursor: undefined },
    });
    expect(
      command(
        'dashboard',
        'widget',
        'available',
        '--limit',
        '20',
        '--cursor',
        '20',
      ),
    ).toEqual({ kind: 'widget-available', page: { limit: 20, cursor: '20' } });
    expect(
      command(
        'dashboard',
        'widget',
        'add',
        'd1',
        '--app',
        'notes',
        '--widget',
        'w',
      ),
    ).toEqual({
      kind: 'widget-add',
      dashboardId: 'd1',
      app: 'notes',
      widgetId: 'w',
      position: undefined,
    });
    expect(
      command(
        'dashboard',
        'widget',
        'add',
        'd1',
        '--app',
        'notes',
        '--widget',
        'w',
        '--breakpoint',
        'tablet',
        '--w',
        '4',
        '--h',
        '3',
      ),
    ).toMatchObject({
      position: {
        breakpoint: 'tablet',
        w: 4,
        h: 3,
        x: undefined,
        y: undefined,
      },
    });
    // Position flags default to the desktop breakpoint.
    expect(
      command('dashboard', 'widget', 'layout', 'd1', 'p1', '--x', '6'),
    ).toEqual({
      kind: 'widget-layout',
      dashboardId: 'd1',
      placementId: 'p1',
      position: {
        breakpoint: 'desktop',
        x: 6,
        y: undefined,
        w: undefined,
        h: undefined,
      },
    });
    expect(command('dashboard', 'widget', 'remove', 'd1', 'p1')).toEqual({
      kind: 'widget-remove',
      dashboardId: 'd1',
      placementId: 'p1',
    });
  });

  it('distinguishes unchanged, replaced and cleared fields', () => {
    expect(command('dashboard', 'update', 'd1', '--name', 'Ops')).toEqual({
      kind: 'update',
      id: 'd1',
      name: 'Ops',
      description: undefined,
      autoRefreshSeconds: undefined,
    });
    expect(
      command('dashboard', 'update', 'd1', '--clear-description'),
    ).toMatchObject({ description: '' });
    expect(
      command('dashboard', 'update', 'd1', '--auto-refresh', '60'),
    ).toMatchObject({ autoRefreshSeconds: 60 });
    expect(
      command('dashboard', 'update', 'd1', '--no-auto-refresh'),
    ).toMatchObject({ autoRefreshSeconds: 0 });
  });

  it('rejects contradictory, ambiguous or unusable input', () => {
    for (const args of [
      ['dashboard'],
      ['dashboard', 'show'],
      ['dashboard', 'list', 'extra'],
      ['dashboard', 'list', '--limit', '0'],
      ['dashboard', 'list', '--limit', '101'],
      ['dashboard', 'list', '--limit', '2.5'],
      ['dashboard', 'list', '--limit'],
      ['dashboard', 'list', '--cursor', 'abc'],
      ['dashboard', 'list', '--cursor', ''],
      ['dashboard', 'widget', 'available', '--limit', '0'],
      ['dashboard', 'widget', 'available', '--cursor', 'x'],
      ['dashboard', 'get'],
      ['dashboard', 'create'],
      ['dashboard', 'create', '--name', '  '],
      ['dashboard', 'create', '--name', 'x'.repeat(501)],
      ['dashboard', 'create', '--name', 'Ops', '--description', ' '],
      ['dashboard', 'update', 'd1'],
      ['dashboard', 'update', '--name', 'Ops'],
      [
        'dashboard',
        'update',
        'd1',
        '--description',
        'a',
        '--clear-description',
      ],
      ['dashboard', 'update', 'd1', '--auto-refresh', '0'],
      ['dashboard', 'update', 'd1', '--auto-refresh', '3601'],
      ['dashboard', 'update', 'd1', '--auto-refresh', '1.5'],
      ['dashboard', 'update', 'd1', '--auto-refresh', '5', '--no-auto-refresh'],
      // Deleting is irreversible and needs an explicit flag.
      ['dashboard', 'delete', 'd1'],
      ['dashboard', 'widget'],
      ['dashboard', 'widget', 'add', 'd1', '--app', 'notes'],
      ['dashboard', 'widget', 'add', '--app', 'notes', '--widget', 'w'],
      [
        'dashboard',
        'widget',
        'add',
        'd1',
        '--app',
        'notes',
        '--widget',
        'w',
        '--breakpoint',
        'tablet',
      ],
      ['dashboard', 'widget', 'layout', 'd1', 'p1'],
      ['dashboard', 'widget', 'layout', 'd1', '--x', '1'],
      [
        'dashboard',
        'widget',
        'layout',
        'd1',
        'p1',
        '--breakpoint',
        'watch',
        '--x',
        '1',
      ],
      ['dashboard', 'widget', 'layout', 'd1', 'p1', '--x', '-1'],
      // Mobile has four columns.
      [
        'dashboard',
        'widget',
        'layout',
        'd1',
        'p1',
        '--breakpoint',
        'mobile',
        '--w',
        '5',
      ],
      ['dashboard', 'widget', 'layout', 'd1', 'p1', '--x', '8', '--w', '6'],
      ['dashboard', 'widget', 'layout', 'd1', 'p1', '--h', '0'],
      ['dashboard', 'widget', 'remove', 'd1'],
      ['dashboard', 'save', 'd1'],
      ['dashboard', 'save', '--file', 'layout.json'],
      ['dashboard', 'save', 'd1', '--file', ''],
    ])
      expect({ args, code: rejected(...args) }).toEqual({
        args,
        code: 'invalid_arguments',
      });
  });
});

describe('dashboard save', () => {
  const place = (id: string, x = 0, y = 0) => ({ id, x, y, w: 2, h: 2 });
  const widget = (id: string) => ({
    id,
    appId: 'app-notes',
    widgetId: `widget-${id}`,
    name: `Widget ${id}`,
  });
  const file = (...ids: string[]) => {
    const items = ids.map((id, index) => place(id, 0, index * 2));
    return {
      dashboard: { id: 'home', name: 'Home' },
      revision: 4,
      widgets: ids.map(widget),
      layouts: { desktop: items, tablet: items, mobile: items },
    };
  };
  const platform = (revision: number) => {
    const save = vi.fn<
      (request: SaveDashboardLayoutRequest) => {
        detail: { dashboard: { id: string }; revision: number };
      }
    >((request) => ({
      detail: { dashboard: { id: request.dashboardId }, revision: 5 },
    }));
    const client = cliClient(
      createRouterTransport(({ service }) => {
        service(DashboardService, {
          getDashboard: () => ({
            detail: {
              dashboard: { id: 'home', name: 'Home' },
              revision,
              widgets: [widget('p1'), widget('p2')],
            },
          }),
          saveDashboardLayout: save,
        });
      }),
    );
    return {
      save,
      run: (ids: string[], removeMissing = false) =>
        client.dashboards.saveLayout({
          dashboardId: 'home',
          layout: parseLayoutFile(file(...ids), 'home'),
          removeMissing,
        }),
    };
  };

  it('maps the file and the flag', () => {
    expect(
      command('dashboard', 'save', 'd1', '--file', '-', '--remove-missing'),
    ).toEqual({
      kind: 'save',
      dashboardId: 'd1',
      file: '-',
      removeMissing: true,
    });
  });

  it.each([
    ['another dashboard', { dashboard: { id: 'other' } }, /of dashboard other/],
    ['no revision', { revision: undefined }, /revision/],
    ['an unknown field', { layout: {} }, /layout/],
    ['a widget twice', { widgets: [widget('p1'), widget('p1')] }, /p1/],
    [
      'an unplaced widget',
      { widgets: [widget('p1'), widget('p3')] },
      /desktop has no place for p3/,
    ],
    [
      'a place outside the grid',
      { layouts: { ...file('p1').layouts, mobile: [place('p1', 4)] } },
      /layouts.mobile.0.x/,
    ],
    [
      'a place for a widget it lacks',
      { layouts: { ...file('p1').layouts, tablet: [place('p9')] } },
      /tablet places p9/,
    ],
  ])('refuses a file with %s', (_name, change, message) => {
    expect(() => parseLayoutFile({ ...file('p1'), ...change }, 'home')).toThrow(
      message,
    );
  });

  it('reads a relative file from --workdir', async () => {
    const workdir = await mkdtemp(path.join(tmpdir(), 'hatch-layout-'));
    try {
      await writeFile(
        path.join(workdir, 'layout.json'),
        JSON.stringify({ ...file('p1'), dashboard: { id: 'other' } }),
      );
      // Only the file's content can name that dashboard; nothing is requested.
      await expect(
        runDashboard(
          [
            'dashboard',
            'save',
            'home',
            '--file',
            'layout.json',
            '--workdir',
            workdir,
          ],
          0,
          new AbortController().signal,
        ),
      ).rejects.toThrow('The layout file is of dashboard other, not home.');
    } finally {
      await rm(workdir, { recursive: true });
    }
  });

  it('saves the whole layout at the revision it was edited from', async () => {
    const { save, run } = platform(4);
    await run(['p1', 'p2', 'mine']);
    expect(save.mock.calls[0][0]).toMatchObject({
      expectedRevision: 4,
      exact: true,
      removedPlacementIds: [],
      widgets: [{ id: 'p1' }, { id: 'p2' }, { id: 'mine' }],
    });
  });

  it('removes what the file leaves out only when told to', async () => {
    const { save, run } = platform(4);
    await expect(run(['p1'])).rejects.toMatchObject({
      code: 'invalid_input',
      message: expect.stringContaining('p2 (Widget p2)'),
    });
    expect(save).not.toHaveBeenCalled();
    await run(['p1'], true);
    expect(save.mock.calls[0][0].removedPlacementIds).toEqual(['p2']);
  });

  it('saves nothing over a dashboard that changed', async () => {
    const { save, run } = platform(6);
    await expect(run(['p1'], true)).rejects.toMatchObject({
      code: 'DASHBOARD_CHANGED',
      exitCode: 6,
    });
    expect(save).not.toHaveBeenCalled();
  });
});

describe('dashboard command output', () => {
  it('names each widget runtime, web for one the platform left unset, and the shortcuts its App keeps', async () => {
    const widget = {
      appId: 'app-notes',
      appSlug: 'notes',
      name: 'Beds',
      defaultSize: { w: 4, h: 3 },
    };
    const client = cliClient(
      createRouterTransport(({ service }) => {
        service(DashboardService, {
          getDashboard: () => ({
            detail: {
              dashboard: { id: 'home', name: 'Home' },
              widgets: [
                {
                  ...widget,
                  id: 'p1',
                  widgetId: 'beds',
                  runtime: 'native',
                  reservedShortcuts: ['mod+k'],
                },
                { ...widget, id: 'p2', widgetId: 'paths', runtime: 'web' },
                { ...widget, id: 'p3', widgetId: 'older' },
              ],
            },
          }),
          listAvailableWidgets: () => ({
            widgets: [
              {
                ...widget,
                widgetId: 'beds',
                runtime: 'native',
                reservedShortcuts: ['mod+k'],
              },
              { ...widget, widgetId: 'older' },
            ],
          }),
        });
      }),
    );
    const detail = await client.dashboards.get('home');
    expect(
      detail.widgets.map(({ widgetId, runtime }) => [widgetId, runtime]),
    ).toEqual([
      ['beds', 'native'],
      ['paths', 'web'],
      ['older', 'web'],
    ]);
    const kept = (all: { reservedShortcuts: string[] }[]) =>
      all.map(({ reservedShortcuts }) => reservedShortcuts);
    expect(kept(detail.widgets)).toEqual([['mod+k'], [], []]);
    const available = await client.dashboards.availableWidgets({ limit: 10 });
    expect(available.widgets.map(({ runtime }) => runtime)).toEqual([
      'native',
      'web',
    ]);
    expect(kept(available.widgets)).toEqual([['mod+k'], []]);
  });
});
