import { describe, expect, it } from 'vitest';
import { notificationLink, openableLink } from '../app/core/links';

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
