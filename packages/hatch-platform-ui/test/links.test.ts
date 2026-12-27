import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  HostContractError,
  LINK_PATH_MAX,
  readLinkOpen,
} from '../app/host/contract';
import { linkTarget, notificationLink, openableLink } from '../app/core/links';
import { hasMoved } from '../app/core/pages';
import {
  hatchLinkPath,
  MAX_DEEP_LINK_LENGTH,
  parseHatchLink,
} from '../app/core/shared/deep-link.gen';

const ORIGIN = 'https://hatch.example.test';

describe('links in a chat', () => {
  it('opens web, mail and phone links, and relative ones on the instance', () => {
    expect(openableLink('https://example.test/guide', ORIGIN)).toBe(
      'https://example.test/guide',
    );
    expect(openableLink('mailto:garden@example.test', ORIGIN)).toBe(
      'mailto:garden@example.test',
    );
    expect(openableLink('tel:+15550100', ORIGIN)).toBe('tel:+15550100');
    expect(openableLink('/apps/seeds', ORIGIN)).toBe(`${ORIGIN}/apps/seeds`);
  });

  it('never opens scripts, documents, credentials or the sign-in handoff', () => {
    for (const link of [
      'javascript:alert(1)',
      'data:text/html,<b>hi</b>',
      'file:///etc/hosts',
      'about:blank',
      'blob:https://hatch.example.test/1',
      'custom-app://open',
      'https://ada:secret@example.test/',
      `${ORIGIN}/api/auth/handoffs/h1`,
      '/api/auth/handoffs/h1',
      '/api/auth/handoffs',
      '/apps/../api/auth/handoffs/h1',
      '/api/auth/%68andoffs/h1',
      '/api/auth/%2568andoffs/h1',
      '/x/%2525252568',
      '/API/Auth/Handoffs/h1',
      '/Api/AUTH/handoffs',
      `${ORIGIN}//api//auth///handoffs/h1`,
      '/api//auth/handoffs/h1',
      '/api/auth//handoffs',
      '/api/auth%2F%2Fhandoffs/h1',
    ])
      expect({ link, url: openableLink(link, ORIGIN) }).toEqual({
        link,
        url: null,
      });
  });

  it('blocks the handoff on an instance whose address is written another way', () => {
    // The same instance, as a host or a link may spell it.
    for (const [origin, spellings] of [
      [
        'https://127.0.0.1',
        ['https://127.1', 'https://0x7f.0.0.1', 'https://2130706433'],
      ],
      ['https://[::1]', ['https://[0:0:0:0:0:0:0:1]', 'https://[::0001]']],
      [
        'https://hatch.example.test',
        [
          'https://HATCH.Example.TEST:443',
          'https://hatch.example.test.',
          'https://hatch.example.test%2e',
          'http://hatch.example.test',
          'http://hatch.example.test.:8080',
        ],
      ],
      [
        'https://127.0.0.1',
        [
          'https://[::ffff:127.0.0.1]',
          'https://[0:0:0:0:0:ffff:7f00:1]',
          'http://127.0.0.1.',
        ],
      ],
    ] as const)
      for (const instance of [origin, ...spellings])
        for (const link of [
          ...spellings.map((spelling) => `${spelling}/api/auth/handoffs/h1`),
          `${origin}/api/auth/handoffs/h1`,
          '/api/auth/handoffs/h1',
        ])
          expect({ instance, link, url: openableLink(link, instance) }).toEqual(
            { instance, link, url: null },
          );
    expect(openableLink('/apps/seeds', 'https://127.1')).toBe(
      'https://127.0.0.1/apps/seeds',
    );
  });
});

describe("a notification's link", () => {
  it('opens Apps and notifications of this instance here', () => {
    expect(notificationLink('hatch://app/seed-swap#plots/3', ORIGIN)).toEqual({
      kind: 'app',
      slug: 'seed-swap',
      route: 'plots/3',
    });
    expect(notificationLink(`${ORIGIN}/app/seed-swap#plots/3`, ORIGIN)).toEqual(
      { kind: 'app', slug: 'seed-swap', route: 'plots/3' },
    );
    expect(notificationLink('/app/seed-swap', ORIGIN)).toEqual({
      kind: 'app',
      slug: 'seed-swap',
      route: '',
    });
    expect(notificationLink('hatch://notifications/log/n7', ORIGIN)).toEqual({
      kind: 'notification',
      id: 'n7',
    });
  });

  it("opens other instances' pages and the web outside", () => {
    expect(
      notificationLink(
        'hatch://app/seed-swap?instance=https://other.example.test#plots',
        ORIGIN,
      ),
    ).toEqual({
      kind: 'url',
      url: 'https://other.example.test/app/seed-swap#plots',
    });
    expect(notificationLink('hatch://settings', ORIGIN)).toEqual({
      kind: 'url',
      url: `${ORIGIN}/settings`,
    });
    expect(notificationLink('https://example.test/forecast', ORIGIN)).toEqual({
      kind: 'url',
      url: 'https://example.test/forecast',
    });
  });

  it("reads this instance's addresses as hatch: links' paths are read", () => {
    // An encoded slash or a dot segment names no App or notification here:
    // the address opens outside as it is, as on the phone.
    for (const path of ['/app/a%2Fb', '/notifications/log/..%2F..%2Fx'])
      expect(notificationLink(`${ORIGIN}${path}`, ORIGIN)).toEqual({
        kind: 'url',
        url: `${ORIGIN}${path}`,
      });
    expect(
      notificationLink(`${ORIGIN}/app/seed-swap#${'x'.repeat(5000)}`, ORIGIN),
    ).toMatchObject({ kind: 'url' });
    expect(notificationLink(`${ORIGIN}/app/seed%2Dswap`, ORIGIN)).toEqual({
      kind: 'app',
      slug: 'seed-swap',
      route: '',
    });
  });

  it('never opens scripts or the sign-in handoff', () => {
    for (const link of [
      'javascript:alert(1)',
      'hatch://api/auth/handoffs/h1',
      `${ORIGIN}/api/auth/handoffs/h1`,
      'hatch://app/x?instance=javascript:alert(1)',
    ])
      expect({ link, opens: notificationLink(link, ORIGIN) }).toEqual({
        link,
        opens: null,
      });
  });
});

describe('a page a hatch: link opens (link.open)', () => {
  it('opens the pages the UI has, as the Mobile app reads their paths', () => {
    const cases: [string, unknown][] = [
      ['/', { kind: 'desk' }],
      ['/dashboard', { kind: 'desk' }],
      ['/dashboards', { kind: 'desk', list: true }],
      ['/dashboard/d1', { kind: 'desk', dashboardId: 'd1' }],
      // The phone's dashboard canvas.
      ['/mobile/dashboard/d1', { kind: 'desk', dashboardId: 'd1' }],
      ['/apps', { kind: 'apps' }],
      ['/app', { kind: 'apps' }],
      ['/app/seeds', { kind: 'app', slug: 'seeds', route: '' }],
      ['/app/seeds#/rows/2', { kind: 'app', slug: 'seeds', route: '/rows/2' }],
      ['/app/seeds/embed#/x', { kind: 'app', slug: 'seeds', route: '/x' }],
      [
        '/app/seeds?appId=a1#/x',
        { kind: 'app', slug: 'seeds', route: '/x', appId: 'a1' },
      ],
      ['/app/seeds/manage', { kind: 'appDetails', slug: 'seeds' }],
      [
        '/app/seeds/manage#schedules',
        { kind: 'appDetails', slug: 'seeds', place: { part: 'schedules' } },
      ],
      [
        '/app/seeds/manage#api/v1.Beds%2FAdd',
        {
          kind: 'appDetails',
          slug: 'seeds',
          place: { part: 'api', item: 'v1.Beds/Add' },
        },
      ],
      [
        '/app/seeds/manage#schedules/daily',
        { kind: 'appDetails', slug: 'seeds', place: { part: 'schedules' } },
      ],
      // An anchor of the web's page that has no page of its own here.
      ['/app/seeds/manage#overview', { kind: 'appDetails', slug: 'seeds' }],
      ['/agent', { kind: 'agent' }],
      [
        '/agent?prompt=Water+the%20beds&appId=a1&x=1',
        { kind: 'agent', prompt: 'Water the beds', appId: 'a1' },
      ],
      ['/agent/c1', { kind: 'agent', chatId: 'c1' }],
      ['/more', { kind: 'me' }],
      ['/settings', { kind: 'me' }],
      ['/settings/backends', { kind: 'me', page: 'backends' }],
      ['/settings/providers', { kind: 'me', page: 'providers' }],
      ['/settings/Agent-Runner', { kind: 'me', page: 'agent-runner' }],
      ['/notifications', { kind: 'notifications' }],
      ['/notifications/log', { kind: 'notifications', log: true }],
      [
        '/notifications/log/n1',
        { kind: 'notifications', notificationId: 'n1' },
      ],
      [
        '/more/notification-history/n1',
        { kind: 'notifications', notificationId: 'n1' },
      ],
      // Percent escapes and a trailing slash read as the grammar reads them.
      ['/agent/%63%31/', { kind: 'agent', chatId: 'c1' }],
    ];
    for (const [path, target] of cases)
      expect({ path, target: linkTarget(path, ORIGIN) }).toEqual({
        path,
        target,
      });
  });

  it('opens other pages of the instance outside, on the instance only', () => {
    expect(linkTarget('/settings/members?tab=2#top', ORIGIN)).toEqual({
      kind: 'url',
      url: `${ORIGIN}/settings/members?tab=2#top`,
    });
    expect(linkTarget('/app/seeds/data', ORIGIN)).toEqual({
      kind: 'url',
      url: `${ORIGIN}/app/seeds/data`,
    });
    // An empty segment never turns the path into another host.
    expect(linkTarget('//elsewhere.test/x', ORIGIN)).toEqual({
      kind: 'url',
      url: `${ORIGIN}/elsewhere.test/x`,
    });
  });

  it('opens nothing for a malformed, reserved or instance-naming path', () => {
    for (const path of [
      '',
      'agent/c1',
      '/api/auth/handoffs/h1',
      '/cli/authorize',
      '/login',
      // The instance routes reserved roots in any letter case.
      '/CLI/authorize',
      '/Login?next=/agent',
      '/aPi/rpc',
      // The phone's own pages.
      '/mobile',
      '/mobile/dashboard',
      '/mobile/dashboard/d.1',
      '/mobile/tabs',
      '/agent/c1?instance=other.example.test',
      '/agent/c%2F1',
      '/agent/../api',
      '/agent/c 1',
      '/agent/c\\1',
      '/dashboard/d.1',
      '/app/se.eds',
      '/notifications/log/n.1',
      '/more/tabs',
      '/more/notification-history',
      `/agent#${'x'.repeat(2049)}`,
    ])
      expect({ path, target: linkTarget(path, ORIGIN) }).toEqual({
        path,
        target: null,
      });
  });

  it('carries the path of the longest link in every form', () => {
    const body = `docs${'/abcdefgh'.repeat(600)}`;
    const paths = ['hatch:', 'hatch://', 'hatch:///'].map((prefix) => {
      const link = `${prefix}${body}`
        .slice(0, MAX_DEEP_LINK_LENGTH)
        .replace(/\/$/, 'x');
      const parsed = parseHatchLink(link);
      return parsed ? hatchLinkPath(parsed) : null;
    });
    // Written without slashes, the link's path is the longest.
    expect(paths.map((path) => path?.length)).toEqual([
      LINK_PATH_MAX,
      LINK_PATH_MAX - 2,
      LINK_PATH_MAX - 3,
    ]);
    for (const path of paths) expect(readLinkOpen({ path })).toEqual({ path });
  });

  it('has a screen for the paths deep-link-vectors.json says', () => {
    // The iOS host opens a web App's `hatch:` link only to these pages: the
    // system browser has no session for the others.
    const { vectors } = JSON.parse(
      readFileSync(
        new URL(
          '../../hatch-platform-api/deep-link-vectors.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      vectors: {
        input: string;
        link: { path: string; screen: boolean } | null;
      }[];
    };
    for (const { input, link } of vectors) {
      if (!link) continue;
      const target = linkTarget(link.path, ORIGIN);
      expect({
        input,
        screen: target !== null && target.kind !== 'url',
        // The hosts' rule does not know the pages of the settings yet.
      }).toEqual({
        input,
        screen: link.screen || hasMoved(`${ORIGIN}${link.path}`, ORIGIN),
      });
    }
  });

  it('reads every path the event may carry', () => {
    // The longest path `link.open` carries still fits in a `hatch:` link.
    const longest = `/docs${'/abcdefgh'.repeat(Math.ceil(LINK_PATH_MAX / 9))}`
      .slice(0, LINK_PATH_MAX)
      .replace(/\/$/, 'x');
    expect(longest).toHaveLength(LINK_PATH_MAX);
    const { path } = readLinkOpen({ path: longest });
    expect(linkTarget(path, ORIGIN)).toEqual({
      kind: 'url',
      url: `${ORIGIN}${longest}`,
    });
    expect(() => readLinkOpen({ path: `${longest}x` })).toThrow(
      HostContractError,
    );
  });
});
