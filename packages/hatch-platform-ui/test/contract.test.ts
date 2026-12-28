/**
 * The `hatch.host.*` contract: what the UI accepts from a host, and that
 * the grant the UI ships with covers every host call it and `@hatch/ui`
 * make.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GRANTED_HOST_CALLS,
  HOST_CALLS,
  HOST_EVENTS,
  HostContractError,
  instanceOrigin,
  readAnnouncementsChanged,
  readAppsAttach,
  readAppsClosed,
  readAppsNavigate,
  readAppsOpen,
  readAppsRoute,
  readConsentsList,
  readConsentsWithdraw,
  readHello,
  readInstancesAdd,
  readInstancesChoose,
  readInstancesList,
  readInstancesRemove,
  readInstancesSelect,
  readLicensesShow,
  readCommand,
  readLinkOpen,
  readPushOpened,
  readPushSet,
  readPushState,
  readSession,
  readSessionSignOut,
  readSignInBegin,
  readSignInEnded,
  readMenuBar,
  readMenuBarOpenAtLogin,
  readServersChanged,
  readStandaloneCreate,
  readStandaloneGet,
  readStandaloneOpen,
  readStandaloneRemove,
  readWidgetRefreshable,
  readWidgetRefreshed,
  readWidgetStarted,
  readWindowChanged,
} from '../app/host/contract';
import { platformUiCapabilities } from '../scripts/prepare';

const ROOT = path.resolve(import.meta.dirname, '..');
const LIBRARY = path.resolve(ROOT, '../../sdk-internal/ui/src');

const hello = (contract: unknown, capabilities: unknown = []) => ({
  contract,
  host: { name: 'Hatch', version: '1.0.0', platform: 'macos' },
  capabilities,
});

function sources(directory: string): string[] {
  return fs
    .readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        /\.tsx?$/.test(entry.name) &&
        !entry.name.endsWith('.test.tsx') &&
        !entry.name.endsWith('.gen.ts'),
    )
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** Every host call name a source passes to `host.call`, `host.post` or a
 * helper named `call` or `post`, written as a literal or as a `HOST_CALLS`
 * entry. */
function calledNames(files: string[]): Set<string> {
  const names = new Set<string>();
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(
      /\b(?:call|post)\(\s*(?:'(hatch\.[^']+)'|HOST_CALLS\.(\w+))/g,
    ))
      names.add(
        match[1] ?? HOST_CALLS[match[2] as keyof typeof HOST_CALLS] ?? '?',
      );
  }
  return names;
}

describe('host contract', () => {
  it('starts only with a host that serves this major', () => {
    expect(readHello(hello({ min: 1, max: 1 }))).toMatchObject({
      contract: { min: 1, max: 1 },
    });
    expect(readHello(hello({ min: 1, max: 3 })).contract.max).toBe(3);
    for (const range of [
      { min: 2, max: 2 },
      { min: 0, max: 0 },
    ]) {
      expect(() => readHello(hello(range))).toThrow(
        expect.objectContaining({
          name: 'HostContractError',
          code: range.min === 0 ? 'invalid_answer' : 'incompatible',
        }),
      );
    }
    for (const value of [
      null,
      hello({ min: 2, max: 1 }),
      hello({ min: 1.5, max: 2 }),
      hello({ min: 1, max: 1 }, 'url.open'),
      { ...hello({ min: 1, max: 1 }), host: { name: '', version: '1' } },
    ])
      expect(() => readHello(value)).toThrow(HostContractError);
  });

  it('tells a host that keeps no language from one whose user picked none', () => {
    const answer = hello({ min: 1, max: 1 });
    expect(readHello(answer)).not.toHaveProperty('language');
    for (const [language, read] of [
      [null, null],
      ['zh-CN', 'zh-CN'],
      [7, null],
    ])
      expect(readHello({ ...answer, language }).language).toBe(read);
  });

  it('knows the application of one App by the App it names, whole', () => {
    const app = {
      origin: 'https://Hatch.example.test',
      id: 'a1',
      slug: 'seed-swap',
      name: 'Seed swap',
    };
    const served = hello({ min: 1, max: 1 });
    expect(readHello(served).app).toBeUndefined();
    expect(readHello({ ...served, app }).app).toEqual({
      ...app,
      origin: 'https://hatch.example.test',
    });
    // Never the whole platform UI in its place.
    for (const bad of [
      null,
      { ...app, origin: 'http://hatch.example.test' },
      { ...app, id: '' },
    ])
      expect(() => readHello({ ...served, app: bad })).toThrow(
        HostContractError,
      );
  });

  it('keeps only the capabilities this version knows', () => {
    expect(
      readHello(
        hello({ min: 1, max: 1 }, ['camera.capture', 'push.register', 7]),
      ).capabilities,
    ).toEqual(['camera.capture']);
  });

  it('accepts an HTTPS instance origin without a path, and a signed-out host', () => {
    expect(instanceOrigin('https://Hatch.Example.test')).toBe(
      'https://hatch.example.test',
    );
    expect(instanceOrigin('http://localhost:3000/')).toBe(
      'http://localhost:3000',
    );
    expect(instanceOrigin('http://[::1]:3000')).toBe('http://[::1]:3000');
    // Written as fetch writes a response's URL.
    expect(instanceOrigin('https://hatch.example.test:443')).toBe(
      'https://hatch.example.test',
    );
    expect(instanceOrigin('http://localhost:80')).toBe('http://localhost');
    expect(instanceOrigin('http://localhost:03000')).toBe(
      'http://localhost:3000',
    );
    for (const bad of [
      // The session token would cross the network in the clear.
      'http://hatch.example.test',
      'http://192.168.1.20:3000',
      'http://localhost.example.test',
      'ftp://example.test',
      'https://example.test/app',
      'https://example.test?x=1',
      'https://user@example.test',
      'https://example.test:70000',
      'javascript:alert(1)',
      '',
    ])
      expect(instanceOrigin(bad)).toBeNull();
    expect(readSession(null)).toBeNull();
    expect(
      readSession({
        origin: 'https://example.test',
        token: 'abc.def',
        user: { id: 'u1', name: 'Avery' },
      }),
    ).toEqual({
      origin: 'https://example.test',
      token: 'abc.def',
      user: { id: 'u1', name: 'Avery', email: null },
    });
    // In a page of the instance the browser holds the session.
    expect(
      readSession({
        origin: 'https://example.test',
        token: null,
        user: { id: 'u1', name: 'Avery' },
      })?.token,
    ).toBeNull();
    for (const bad of [
      { origin: 'https://example.test', user: { id: 'u1', name: '' } },
      {
        origin: 'https://example.test/x',
        token: 't',
        user: { id: 'u1', name: '' },
      },
      {
        origin: 'https://example.test',
        token: '',
        user: { id: 'u1', name: '' },
      },
      {
        origin: 'https://example.test',
        token: 'a b',
        user: { id: 'u1', name: '' },
      },
      { origin: 'https://example.test', token: 't', user: { name: '' } },
      // Longer than the 8 KiB a host takes at sign-in.
      {
        origin: 'https://example.test',
        token: 'a'.repeat(8193),
        user: { id: 'u1', name: '' },
      },
    ])
      expect(() => readSession(bad)).toThrow(HostContractError);
    // A token as long as a host may hold one.
    expect(
      readSession({
        origin: 'https://example.test',
        token: 'a'.repeat(8192),
        user: { id: 'u1', name: 'Avery' },
      })?.token,
    ).toHaveLength(8192);
  });

  it('writes an instance origin as the URL standard does, so one instance has one origin', () => {
    for (const [spelling, origin] of [
      ['https://127.1', 'https://127.0.0.1'],
      ['https://0x7f.0.0.1', 'https://127.0.0.1'],
      ['https://2130706433:8443', 'https://127.0.0.1:8443'],
      ['https://[0:0:0:0:0:0:0:1]', 'https://[::1]'],
      ['https://[2001:DB8:0:0:0:0:0:1]', 'https://[2001:db8::1]'],
      // Loopback once written the standard way: the token stays on the
      // device.
      ['http://127.1:3000', 'http://127.0.0.1:3000'],
      ['http://0x7f000001', 'http://127.0.0.1'],
      ['http://[0:0::1]:3000', 'http://[::1]:3000'],
    ])
      expect({ spelling, origin: instanceOrigin(spelling) }).toEqual({
        spelling,
        origin,
      });
    // Not loopback, however it is written.
    for (const bad of ['http://10.1', 'http://0x7f.1.example.test'])
      expect(instanceOrigin(bad)).toBeNull();
    expect(
      readSession({
        origin: 'https://127.1:443/',
        token: 't',
        user: { id: 'u1', name: '' },
      })?.origin,
    ).toBe('https://127.0.0.1');
  });

  it('writes every origin in origin-vectors.json as the hosts must', () => {
    // The Swift host (clients/ios) reads the same vectors, so a host and
    // the UI never disagree on which instance an address names.
    const { vectors } = JSON.parse(
      fs.readFileSync(
        new URL('../origin-vectors.json', import.meta.url),
        'utf8',
      ),
    ) as { vectors: { input: string; origin: string | null }[] };
    expect(vectors.length).toBeGreaterThan(50);
    for (const { input, origin } of vectors)
      expect({ input, origin: instanceOrigin(input) }).toEqual({
        input,
        origin,
      });
  });

  it('reads App session answers, from a 1.0 host and with codes and reasons to come', () => {
    expect(readAppsOpen({ sessionId: 's1' })).toEqual({
      sessionId: 's1',
      presentation: 'embedded',
    });
    expect(readAppsOpen({ sessionId: 's1', presentation: 'external' })).toEqual(
      { sessionId: 's1', presentation: 'external' },
    );
    // Swift and Kotlin encoders write an absent optional field as null.
    expect(
      readAppsOpen({ sessionId: 's1', presentation: null, error: null }),
    ).toEqual({ sessionId: 's1', presentation: 'embedded' });
    expect(
      readAppsOpen({
        sessionId: null,
        error: { code: 'too_many', message: null },
      }),
    ).toEqual({ error: { code: 'too_many', message: '' } });
    expect(
      readAppsOpen({ error: { code: 'too_many', message: 'At most 12.' } }),
    ).toEqual({ error: { code: 'too_many', message: 'At most 12.' } });
    // A code this UI does not know yet is kept: the screen says something
    // general.
    expect(readAppsOpen({ error: { code: 'quota_exceeded' } })).toEqual({
      error: { code: 'quota_exceeded', message: '' },
    });
    for (const bad of [
      null,
      {},
      { sessionId: '' },
      { sessionId: 's1', presentation: 'popup' },
      { error: 'too_many' },
      { error: { message: 'no code' } },
    ])
      expect(() => readAppsOpen(bad)).toThrow(HostContractError);
    expect(readAppsAttach({ attached: false })).toEqual({ attached: false });
    for (const bad of [null, {}, 'yes', { attached: 'no' }])
      expect(() => readAppsAttach(bad)).toThrow(HostContractError);
    expect(readAppsClosed({ sessionId: 's1', reason: 'evicted' })).toEqual({
      sessionId: 's1',
      reason: 'evicted',
    });
    // A reason the UI does not know, or none, is `closed`.
    for (const reason of [undefined, 'suspended'])
      expect(readAppsClosed({ sessionId: 's1', reason })).toEqual({
        sessionId: 's1',
        reason: 'closed',
      });
    expect(readAppsClosed({ reason: 'closed' })).toBeNull();
    expect(
      readHello(
        hello({ min: 1, max: 1 }, ['apps.open', 'apps.attach', 'apps.close']),
      ).capabilities,
    ).toEqual(['apps.open', 'apps.attach', 'apps.close']);
  });

  it('reads the widget events, and drops those it cannot use', () => {
    expect(
      readHello(hello({ min: 1, max: 1 }, ['apps.open', 'widgets']))
        .capabilities,
    ).toEqual(['apps.open', 'widgets']);
    expect(readWidgetStarted({ sessionId: 'w1' })).toEqual({ sessionId: 'w1' });
    expect(readWidgetRefreshable({ sessionId: 'w1', supported: true })).toEqual(
      { sessionId: 'w1', supported: true },
    );
    expect(
      readWidgetRefreshed({ sessionId: 'w1', requestId: 'r1', ok: false }),
    ).toEqual({ sessionId: 'w1', requestId: 'r1', ok: false });
    expect(
      readAppsNavigate({ sessionId: 'w1', slug: 'harvest-log', route: null }),
    ).toEqual({ sessionId: 'w1', slug: 'harvest-log', route: '' });
    expect(
      readAppsNavigate({
        sessionId: 'w1',
        slug: 'harvest-log',
        route: '/beds',
      }),
    ).toEqual({ sessionId: 'w1', slug: 'harvest-log', route: '/beds' });
    for (const bad of [null, {}, { sessionId: '' }, { sessionId: 7 }])
      expect(readWidgetStarted(bad)).toBeNull();
    for (const bad of [
      { sessionId: 'w1' },
      { sessionId: 'w1', supported: 'yes' },
    ])
      expect(readWidgetRefreshable(bad)).toBeNull();
    for (const bad of [
      { sessionId: 'w1', requestId: 'r1' },
      { sessionId: 'w1', requestId: '', ok: true },
    ])
      expect(readWidgetRefreshed(bad)).toBeNull();
    for (const bad of [
      { sessionId: 'w1', slug: '../admin', route: '' },
      { sessionId: 'w1', slug: 'harvest-log', route: 7 },
      { sessionId: 'w1', route: '' },
    ])
      expect(readAppsNavigate(bad)).toBeNull();
  });

  it('reads where an App is, its home too', () => {
    for (const route of ['', 'beds/3?a=b%20c'])
      expect(readAppsRoute({ sessionId: 's1', route })).toEqual({
        sessionId: 's1',
        route,
      });
    for (const bad of [
      null,
      { sessionId: 's1' },
      { route: 'beds/3' },
      { sessionId: 's1', route: 'a'.repeat(2049) },
    ])
      expect(readAppsRoute(bad)).toBeNull();
  });

  it('reads push answers, with codes and permissions to come', () => {
    expect(readHello(hello({ min: 1, max: 1 }, ['push'])).capabilities).toEqual(
      ['push'],
    );
    expect(readPushState({ enabled: true, permission: 'granted' })).toEqual({
      enabled: true,
      permission: 'granted',
    });
    // A permission the UI does not know, or none, is `prompt`.
    for (const permission of [undefined, null, 'provisional'])
      expect(readPushState({ enabled: false, permission })).toEqual({
        enabled: false,
        permission: 'prompt',
      });
    expect(
      readPushSet({ enabled: true, permission: 'granted', error: null }),
    ).toEqual({ enabled: true, permission: 'granted' });
    expect(
      readPushSet({ error: { code: 'permission_denied', message: null } }),
    ).toEqual({ error: { code: 'permission_denied', message: '' } });
    expect(
      readPushSet({ error: { code: 'quota', message: 'Later.' } }),
    ).toEqual({ error: { code: 'quota', message: 'Later.' } });
    for (const bad of [null, {}, { enabled: 'yes' }])
      expect(() => readPushState(bad)).toThrow(HostContractError);
    for (const bad of [null, { error: 'denied' }, { error: { message: 'x' } }])
      expect(() => readPushSet(bad)).toThrow(HostContractError);
    expect(readPushOpened({ notificationId: 'n1', extra: true })).toEqual({
      notificationId: 'n1',
    });
    for (const bad of [null, {}, { notificationId: '' }, { notificationId: 7 }])
      expect(() => readPushOpened(bad)).toThrow(HostContractError);
  });

  it('reads the link event, by its shape only', () => {
    expect(
      readHello(hello({ min: 1, max: 1 }, ['links'])).capabilities,
    ).toEqual(['links']);
    expect(readLinkOpen({ path: '/agent/c1#x', extra: true })).toEqual({
      path: '/agent/c1#x',
    });
    for (const bad of [
      null,
      {},
      { path: 7 },
      { path: '' },
      { path: 'agent/c1' },
      { path: 'https://elsewhere.test/' },
      { path: `/${'a'.repeat(4096)}` },
    ])
      expect(() => readLinkOpen(bad)).toThrow(HostContractError);
  });

  it('reads the commands, and passes over one it does not know', () => {
    expect(
      readHello(hello({ min: 1, max: 1 }, ['commands'])).capabilities,
    ).toEqual(['commands']);
    for (const command of [
      'back',
      'openInBrowser',
      'toggleSidebar',
      'reload',
      'settings',
    ])
      expect(readCommand({ command, extra: true })).toEqual({ command });
    expect(readCommand({ command: 'zoomIn' })).toBe(null);
    for (const bad of [null, 'back', {}, { command: 7 }])
      expect(() => readCommand(bad)).toThrow(HostContractError);
  });

  it('reads the downloads capability', () => {
    expect(
      readHello(hello({ min: 1, max: 1 }, ['downloads'])).capabilities,
    ).toEqual(['downloads']);
  });

  it('reads the folds, and drops the ones it cannot lay out around', () => {
    expect(
      readHello(hello({ min: 1, max: 1 }, ['window'])).capabilities,
    ).toEqual(['window']);
    const fold = {
      bounds: { x: 415, y: 0, width: 20, height: 900 },
      orientation: 'vertical',
      state: 'halfOpened',
      occludes: false,
    };
    expect(readWindowChanged({ folds: [fold], extra: 1 })).toEqual({
      folds: [fold],
    });
    expect(readWindowChanged({ folds: [] })).toEqual({ folds: [] });
    // A fold running a way this version does not know is left out; a state
    // it does not know lays out as a flat one.
    expect(
      readWindowChanged({
        folds: [
          { ...fold, orientation: 'diagonal' },
          { ...fold, state: 'tented' },
        ],
      }),
    ).toEqual({ folds: [{ ...fold, state: 'flat' }] });
    for (const bad of [
      null,
      {},
      { folds: {} },
      { folds: [null] },
      { folds: Array.from({ length: 9 }, () => fold) },
      { folds: [{ ...fold, bounds: { x: 1, y: 0, width: -1, height: 9 } }] },
      { folds: [{ ...fold, bounds: { x: 'a', y: 0, width: 1, height: 9 } }] },
      { folds: [{ ...fold, bounds: { ...fold.bounds, x: 1e9 } }] },
      { folds: [{ ...fold, bounds: { ...fold.bounds, y: Number.NaN } }] },
      { folds: [{ ...fold, orientation: 7 }] },
      { folds: [{ ...fold, state: undefined }] },
      { folds: [{ ...fold, state: true }] },
      { folds: [{ ...fold, occludes: 'no' }] },
    ])
      expect(() => readWindowChanged(bad)).toThrow(HostContractError);
  });

  it('reads what Apps were allowed, a capability it does not know too', () => {
    const consent = {
      appId: 'a1',
      capability: 'alarm',
      at: '2026-12-25T08:00:00Z',
    };
    expect(
      readConsentsList({
        consents: [
          { ...consent, later: 1 },
          { ...consent, capability: 'telepathy', at: null },
          { ...consent, at: 'yesterday' },
          { ...consent, params: { read: ['steps'], write: [] } },
          { ...consent, params: { read: 'steps' } },
        ],
      }),
    ).toEqual([
      consent,
      { ...consent, capability: 'telepathy', at: null },
      { ...consent, at: null },
      { ...consent, params: { read: ['steps'], write: [] } },
      consent,
    ]);
    for (const bad of [
      null,
      {},
      { consents: {} },
      { consents: [null] },
      { consents: [{ ...consent, appId: '' }] },
      { consents: [{ ...consent, capability: 7 }] },
    ])
      expect(() => readConsentsList(bad)).toThrow(HostContractError);
    expect(readConsentsWithdraw({ withdrawn: false })).toEqual({
      withdrawn: false,
    });
    for (const bad of [null, {}, { withdrawn: 'yes' }])
      expect(() => readConsentsWithdraw(bad)).toThrow(HostContractError);
  });

  it('reads the servers whole, or not at all', () => {
    const servers = [
      { sessionId: 's1', appId: 'a1', reachable: true, reason: null },
      { sessionId: 's2', appId: 'a2', reachable: false, reason: 'no-network' },
    ];
    expect(
      readServersChanged({ servers: servers.map((s) => ({ ...s, later: 1 })) }),
    ).toEqual({ servers });
    // A host older than 1.24 does not say whose they are.
    expect(
      readServersChanged({ servers: [{ sessionId: 's1', reachable: true }] }),
    ).toEqual({ servers: [{ ...servers[0], appId: null }] });
    // Part of a list would hide a server that runs.
    for (const bad of [
      null,
      {},
      { servers: {} },
      { servers: [...servers, { sessionId: 's3' }] },
      { servers: [{ sessionId: '', reachable: true }] },
      { servers: Array(201).fill(servers[0]) },
    ])
      expect(readServersChanged(bad)).toBeNull();
  });

  it('reads the answers, from a host that answers sign-out with nothing', () => {
    const all = [
      'session.signOut',
      'theme',
      'language',
      'licenses',
      'consents',
      'servers',
    ];
    expect(readHello(hello({ min: 1, max: 1 }, all)).capabilities).toEqual(all);
    expect(readSessionSignOut({ signedOut: false })).toEqual({
      signedOut: false,
    });
    for (const done of [
      null,
      undefined,
      {},
      { signedOut: true },
      { signedOut: true, error: null },
    ])
      expect(readSessionSignOut(done)).toEqual({ signedOut: true });
    // An error is a failure, even beside `signedOut`.
    expect(
      readSessionSignOut({
        signedOut: true,
        error: { code: 'keychain', message: 'The keychain is locked.' },
      }),
    ).toEqual({
      error: { code: 'keychain', message: 'The keychain is locked.' },
    });
    expect(readSessionSignOut({ error: { code: 'offline' } })).toEqual({
      error: { code: 'offline', message: '' },
    });
    for (const bad of [
      'yes',
      { signedOut: 'no' },
      { error: 'no' },
      { error: { message: 'no code' } },
    ])
      expect(() => readSessionSignOut(bad)).toThrow(HostContractError);
    expect(readLicensesShow({ opened: false })).toEqual({ opened: false });
    for (const bad of [null, {}, { opened: 'yes' }])
      expect(() => readLicensesShow(bad)).toThrow(HostContractError);
  });

  it('reads the instance picker, one row per instance', () => {
    const all = ['instances', 'instances.choose'];
    expect(readHello(hello({ min: 1, max: 1 }, all)).capabilities).toEqual(all);
    const avery = { id: 'u1', name: 'Avery', email: null };
    expect(
      readInstancesList({
        instances: [
          { origin: 'https://Hatch.Example.test:443/', user: avery },
          // The same instance written another way is one row.
          { origin: 'https://hatch.example.test', user: null },
          { origin: 'http://localhost:3000', user: null, expired: true },
        ],
        current: 'https://HATCH.example.test',
      }),
    ).toEqual({
      instances: [
        { origin: 'https://hatch.example.test', user: avery, expired: false },
        { origin: 'http://localhost:3000', user: null, expired: true },
      ],
      current: 'https://hatch.example.test',
    });
    // An entry the UI cannot read is left out; the others stay.
    expect(
      readInstancesList({
        instances: [
          { origin: 'http://hatch.example.test', user: null },
          { origin: 'https://hatch.example.test', user: {} },
          { origin: 'https://ok.example.test', user: null },
        ],
        current: 'https://hatch.example.test',
      }),
    ).toEqual({
      instances: [
        { origin: 'https://ok.example.test', user: null, expired: false },
      ],
      current: null,
    });
    // A current instance that is not listed is none.
    expect(
      readInstancesList({ instances: [], current: 'https://other.test' })
        .current,
    ).toBeNull();
    for (const bad of [null, {}, { instances: 'https://hatch.example.test' }])
      expect(() => readInstancesList(bad)).toThrow(HostContractError);

    expect(
      readInstancesAdd({
        instance: { origin: 'https://hatch.example.test', user: null },
      }),
    ).toEqual({
      instance: {
        origin: 'https://hatch.example.test',
        user: null,
        expired: false,
      },
    });
    expect(
      readInstancesAdd({ error: { code: 'not_hatch', message: 'No.' } }),
    ).toEqual({ error: { code: 'not_hatch', message: 'No.' } });
    expect(readInstancesRemove({ removed: false })).toEqual({ removed: false });
    expect(() => readInstancesRemove(null)).toThrow(HostContractError);
    // A host may stop the engine before it answers a switch.
    for (const done of [null, {}, { selected: true }])
      expect(readInstancesSelect(done)).toEqual({ selected: true });
    expect(
      readInstancesSelect({ error: { code: 'signed_out', message: '' } }),
    ).toEqual({ error: { code: 'signed_out', message: '' } });
    expect(readInstancesChoose({ opened: false })).toEqual({ opened: false });
    expect(() => readInstancesChoose(null)).toThrow('instances.choose answer');
  });

  it("opens no page for a sign-in but the instance's own approval page", () => {
    const origin = 'https://hatch.example.test';
    const attempt = {
      attemptId: 'a1',
      userCode: 'ABCD-EFGH',
      verificationUrl: `${origin}/cli/authorize?user_code=ABCD-EFGH`,
      expiresAt: 1_800_000_000_000,
    };
    expect(readSignInBegin(origin, attempt)).toEqual(attempt);
    expect(
      readSignInBegin(origin, { error: { code: 'refused', message: 'No.' } }),
    ).toEqual({ error: { code: 'refused', message: 'No.' } });
    for (const verificationUrl of [
      'https://evil.example.test/cli/authorize?user_code=ABCD-EFGH',
      `${origin}:8443/cli/authorize?user_code=ABCD-EFGH`,
      `http://hatch.example.test/cli/authorize?user_code=ABCD-EFGH`,
      `${origin}/login?user_code=ABCD-EFGH`,
      `${origin}/cli/authorize?user_code=WXYZ-0000`,
      `${origin}/cli/authorize?user_code=ABCD-EFGH&next=/x`,
      `${origin}/cli/authorize?user_code=ABCD-EFGH&user_code=ABCD-EFGH`,
      `${origin}/cli/authorize?user_code=ABCD-EFGH#x`,
      `https://me:pw@hatch.example.test/cli/authorize?user_code=ABCD-EFGH`,
      `${origin}/cli/authorize?user_code=ABCD-EFGH\n`,
    ])
      expect(() =>
        readSignInBegin(origin, { ...attempt, verificationUrl }),
      ).toThrow(HostContractError);
    for (const bad of [
      { ...attempt, attemptId: '' },
      { ...attempt, userCode: 'AB CD' },
      { ...attempt, expiresAt: 'soon' },
      // Seconds, not milliseconds: it would expire at once.
      { ...attempt, expiresAt: 1_800_000_000 },
    ])
      expect(() => readSignInBegin(origin, bad)).toThrow(HostContractError);

    expect(readSignInEnded({ attemptId: 'a1', outcome: 'denied' })).toEqual({
      attemptId: 'a1',
      outcome: 'denied',
    });
    // An outcome to come reads as a failure, never as signed in.
    expect(readSignInEnded({ attemptId: 'a1', outcome: 'mfa' })).toEqual({
      attemptId: 'a1',
      outcome: 'failed',
    });
    expect(readSignInEnded({ outcome: 'signed_in' })).toBeNull();
  });

  it('reads announcements, leaving out what it cannot show', () => {
    const entry = {
      id: 'a',
      severity: 'critical',
      title: { en: 'Update now' },
      body: { en: 'Text' },
      actions: [{ label: { en: 'Open' }, url: 'https://example.test/a' }],
    };
    expect(readAnnouncementsChanged({ announcements: [] })).toEqual({
      announcements: [],
    });
    expect(
      readAnnouncementsChanged({
        announcements: [
          entry,
          // The same one twice, and three nobody could read.
          { ...entry, title: { en: 'Again' } },
          { ...entry, id: 'b', title: { 'zh-CN': '更新' } },
          { ...entry, id: 'c', body: null },
          null,
          {
            ...entry,
            id: 'd',
            severity: 'dire',
            actions: [
              { label: { en: 'Run' }, url: 'javascript:alert(1)' },
              { label: { en: 'Settings' }, url: 'hatch://settings' },
              { label: {}, url: 'https://example.test/' },
              { label: { en: 'Page' }, url: 'http://example.test/' },
            ],
          },
          { ...entry, id: 'e', actions: undefined },
        ],
      }),
    ).toEqual({
      announcements: [
        entry,
        {
          ...entry,
          id: 'd',
          severity: 'important',
          actions: [{ label: { en: 'Page' }, url: 'http://example.test/' }],
        },
        { ...entry, id: 'e', actions: [] },
      ],
    });
    const many = Array.from({ length: 20 }, (_, i) => ({
      ...entry,
      id: `m${i}`,
      actions: Array(5).fill(entry.actions[0]),
    }));
    const read = readAnnouncementsChanged({ announcements: many });
    expect(read.announcements.map(({ id }) => id)).toEqual(
      many.slice(0, 8).map(({ id }) => id),
    );
    expect(read.announcements[0]?.actions).toHaveLength(3);
    for (const bad of [null, [], {}, { announcements: {} }])
      expect(() => readAnnouncementsChanged(bad)).toThrow(HostContractError);
  });

  it('reads what the host did with an application of one App', () => {
    expect(readStandaloneGet({ made: false })).toEqual({ made: false });
    expect(readStandaloneCreate({ made: true })).toEqual({ made: true });
    expect(readStandaloneOpen({ opened: false })).toEqual({ opened: false });
    expect(readStandaloneRemove({ signedOut: false })).toEqual({
      signedOut: false,
    });
    const error = { code: 'running', message: 'It is open.' };
    expect(readStandaloneCreate({ error })).toEqual({ error });
    expect(readStandaloneRemove({ error })).toEqual({ error });
    // Never taken for done.
    for (const bad of [null, {}, { made: false }, { signedOut: 'yes' }]) {
      expect(() => readStandaloneCreate(bad)).toThrow(HostContractError);
      expect(() => readStandaloneRemove(bad)).toThrow(HostContractError);
    }
  });

  it('reads the menu bar', () => {
    const flags = { shown: true, fits: false, elsewhere: true };
    const items = [{ appId: 'a1', name: 'Water', ...flags }];
    const state = { items, openAtLogin: 'needsApproval' };
    expect(readMenuBar(state)).toEqual(state);
    // The host has not read the Apps yet: not the same as none.
    expect(readMenuBar({ items: null, openAtLogin: null }).items).toBeNull();
    // A state this UI does not know is no switch.
    expect(readMenuBar({ items, openAtLogin: 'later' }).openAtLogin).toBeNull();
    expect(readMenuBarOpenAtLogin(state)).toEqual(state);
    const error = { code: 'failed', message: 'Not permitted.' };
    expect(readMenuBarOpenAtLogin({ error })).toEqual({ error });
    for (const bad of [null, {}, { items: [{ appId: 'a1' }] }, { error }])
      expect(() => readMenuBar(bad)).toThrow(HostContractError);
  });

  it('grants every host call the UI and @hatch/ui make', () => {
    const granted = platformUiCapabilities().host as string[];
    expect([...granted].sort()).toEqual([...GRANTED_HOST_CALLS].sort());
    // The names hosts answer, spelled out: renaming one breaks hosts.
    expect(granted).toEqual(
      expect.arrayContaining([
        'hatch.host.instances.list',
        'hatch.host.instances.add',
        'hatch.host.instances.remove',
        'hatch.host.instances.select',
        'hatch.host.instances.choose',
        'hatch.host.signIn.begin',
        'hatch.host.signIn.cancel',
      ]),
    );
    expect(HOST_EVENTS.signInEnded).toBe('hatch.host.signIn.ended');
    const used = calledNames([
      ...sources(path.join(ROOT, 'app')),
      ...sources(LIBRARY),
    ]);
    // The scan finds the calls (a regression in it would pass vacuously).
    expect(used).toContain(HOST_CALLS.hello);
    expect(used).toContain('hatch.theme.get');
    expect(used).toContain('hatch.nav.setRoute');
    // `@hatch/ui` opens a link outside only for an App
    // (`docs/app-native-runtime.md`, "Files, links, the clipboard and sharing"). The UI
    // opens links with `url.open`, and is granted neither.
    const forApps = ['hatch.links.open', 'hatch.native.supports'];
    expect(granted.filter((name) => forApps.includes(name))).toEqual([]);
    for (const name of [...used].filter((one) => !forApps.includes(one)))
      expect(granted).toContain(name);
  });
});
