/**
 * The chat to start on a wide Desk (`QuickChat.tsx`): it goes on in the
 * Agent, says why it did not start, keeps what is written while the window
 * is too narrow for it, and asks the instance nothing meanwhile.
 */
import { expect, open, test } from 'nsh/test';
import type { App, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const WIDE = 2000;
const NARROW = 1800;

type Chat = { id: string; title: string; updatedAt: string; activity: string };
const chat = (id: string, title: string, activity = 'idle'): Chat => ({
  id,
  title,
  updatedAt: '2026-12-07T09:00:00.000Z',
  activity,
});

async function desk(
  options: {
    width?: number;
    models?: unknown[];
    /** What starting a run answers, one after another; then it starts. */
    starts?: (StubResponse | Promise<StubResponse>)[];
  } = {},
) {
  const state = {
    chats: [
      chat('c1', 'Seed swap', 'needs_input'),
      chat('c2', 'Compost'),
      chat('c3', 'Harvest'),
      chat('c4', 'Tool shed'),
    ],
    models: options.models ?? [{ modelId: 'm1' }],
  };
  const starts = [...(options.starts ?? [])];
  const runs: Record<string, unknown>[] = [];
  const lists: Record<string, unknown>[] = [];
  let made = 0;
  const rpc = (method: string, body: Record<string, unknown>): unknown => {
    switch (method) {
      case 'ListSessions':
        lists.push(body);
        return { sessions: state.chats.slice(0, Number(body.limit)) };
      case 'GetSession': {
        const found = state.chats.find((entry) => entry.id === body.id);
        return found && { session: { ...found, messages: [] } };
      }
      case 'CreateSession': {
        const id = `n${++made}`;
        state.chats = [chat(id, ''), ...state.chats];
        return { id };
      }
      case 'ListDashboards':
        return { dashboards: [{ id: 'd1', name: 'Garden', pinned: true }] };
      case 'GetDashboard':
        return {
          detail: {
            dashboard: { id: 'd1', name: 'Garden', pinned: true },
            revision: 1,
            layouts: { desktop: [], tablet: [], mobile: [] },
            widgets: [],
          },
        };
      case 'ListApps':
        return { resources: [] };
      case 'ListPins':
        return { appPins: [] };
      case 'ListTaskRuns':
        return { runs: [] };
      case 'GetModelCatalog':
        return state.models.length === 0
          ? { providers: [] }
          : {
              providers: [{ id: 'p1', models: state.models }],
              defaultModel: { providerId: 'p1', modelId: 'm1' },
            };
      default:
        return undefined;
    }
  };
  const app = await open('./dev/web-page.tsx', {
    platform: 'web',
    width: options.width ?? WIDE,
    height: 1000,
    clock: {},
    network: {
      [`POST ${ORIGIN}/*`]: (request: StubRequest) => {
        const body = JSON.parse(request.body ?? '{}');
        if (request.url.endsWith('/api/agent/runs')) {
          runs.push(body);
          return (
            starts.shift() ?? {
              body: {
                runId: `r${runs.length}`,
                startedAt: '2026-12-07T09:01:00.000Z',
                userTurn: 1,
              },
            }
          );
        }
        const answer = rpc(request.url.split('/').pop() ?? '', body);
        return answer
          ? { body: answer }
          : { status: 404, body: { code: 'not_found', message: 'None.' } };
      },
      [`GET ${ORIGIN}/*`]: { status: 404, body: '' },
    },
    host: {
      params: { address: `${ORIGIN}/dashboard` },
      handlers: {
        'hatch.host.url.open': { opened: true },
        'hatch.host.session.expired': null,
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '1.0.0', platform: 'web' },
          capabilities: ['url.open'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: null,
          user: { id: 'u1', name: 'Avery Example', email: null },
        },
      },
    },
  });
  return { app, state, runs, lists };
}

/** What the page wrote into the address and the history. */
const written = (app: App) =>
  app.host
    .posts()
    .map(({ data }) => data as { url: string; history?: string })
    .filter(({ history }) => history)
    .map(({ url, history }) => `${history} ${url.slice(ORIGIN.length)}`);

/** Whether the browser asks before the page goes. */
const asks = (app: App) =>
  app.host
    .posts()
    .map(({ data }) => (data as { asks?: boolean }).asks)
    .filter((asked) => asked !== undefined)
    .at(-1) ?? false;

const lost: StubResponse = { status: 503, body: { code: 'unavailable' } };

test('starts a chat from the Desk, which goes on in the Agent', async () => {
  const { app, runs, lists } = await desk();
  await app.waitFor('text:Harvest');
  expect(lists).toEqual([{ limit: 3 }]);
  expect(app.shows('text:Seed swap')).toBe(true);
  await app.type('label:Message', 'A log of my harvest');
  await app.press('label:Send');
  await app.waitFor('text:Describe an app to build');
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({
    sessionId: 'n1',
    content: [{ type: 'text', text: 'A log of my harvest' }],
  });
  // An entry of its own: the browser's back leads to the Desk.
  await app.waitUntil(() => written(app).includes('push /agent/n1'));
  await app.press('text:Desk');
  await app.waitFor('text:Compost');
  expect(app.value('label:Message')).toBe('');
  await app.press('text:Compost');
  await app.waitUntil(() => written(app).at(-1) === 'push /agent/c2');
});

test('leaves the user where they went while the chat was started', async () => {
  let answer: (response: StubResponse) => void = () => undefined;
  const { app, runs } = await desk({
    starts: [new Promise((resolve) => (answer = resolve))],
  });
  await app.type('label:Message', 'A log of my harvest');
  await app.press('label:Send');
  await app.waitUntil(() => runs.length === 1);
  await app.press('text:All apps >> nth=0');
  await app.waitUntil(() => written(app).at(-1) === 'push /apps');
  answer({
    body: { runId: 'r1', startedAt: '2026-12-07T09:01:00.000Z', userTurn: 1 },
  });
  await app.clock?.runFor(2_000);
  expect(written(app).at(-1)).toBe('push /apps');
});

test('says why a chat did not start, and sends to another once the user took it', async () => {
  const { app, runs } = await desk({ starts: [lost, lost] });
  await app.type('label:Message', 'A log of my harvest');
  await app.press('label:Send');
  await app.waitFor('text:Could not start a chat');
  expect(app.value('label:Message')).toBe('A log of my harvest');
  // The chat is there, with nothing in it: the user goes on in the Agent.
  await app.waitFor('text:New chat');
  await app.press('text:New chat');
  await app.waitFor('text:Describe an app to build');
  await app.press('text:Desk');
  await app.press('label:Send');
  await app.waitUntil(() => runs.length === 3);
  expect(runs.map((run) => run.sessionId)).toEqual(['n1', 'n1', 'n2']);
});

test('keeps what is written while the window is too narrow, and asks nothing', async () => {
  const { app, lists } = await desk();
  await app.type('label:Message', 'Half a thought');
  await app.setViewport(NARROW, 1000);
  await app.waitUntil(() => !app.shows('text:Recent chats'));
  expect(app.shows('label:Message')).toBe(false);
  expect(asks(app)).toBe(true);
  const asked = lists.length;
  await app.clock?.runFor(60_000);
  // Neither when the user comes back to the Desk.
  await app.press('label:Notifications');
  await app.press('text:Desk');
  await app.clock?.runFor(60_000);
  expect(lists).toHaveLength(asked);
  await app.setViewport(WIDE, 1000);
  await app.waitFor('text:Harvest');
  expect(app.value('label:Message')).toBe('Half a thought');
  await app.clear('label:Message');
  expect(asks(app)).toBe(false);

  const small = await desk({ width: NARROW });
  await small.app.waitFor('label:Garden, switch dashboard');
  await small.app.clock?.runFor(60_000);
  expect(small.lists).toEqual([]);
});

test('leads to the providers without a model, and follows one added', async () => {
  const { app, state } = await desk({ models: [] });
  await app.waitFor('text:Connect an AI provider to start');
  expect(app.shows('label:Message')).toBe(false);
  await app.press('label:Go to Settings');
  await app.waitFor('text:Add provider');
  await app.press('text:Desk');
  state.models = [{ modelId: 'm1' }];
  await app.clock?.runFor(15_000);
  await app.waitFor('label:Message');
});
