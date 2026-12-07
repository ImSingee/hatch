import { describe, expect, it } from 'vitest';
import { openableLink } from '../app/core/links';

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
    ])
      expect({ link, url: openableLink(link, ORIGIN) }).toEqual({
        link,
        url: null,
      });
  });
});
