import { describe, expect, it, vi } from 'vitest';

vi.mock('~server/apps', () => ({
  getAppBySlug: vi.fn<() => Promise<null>>(),
}));

const { movedAppHref } = await import('./app-address');

describe('movedAppHref', () => {
  it('moves every page of the App, keeping the sub-page, search and raw hash', () => {
    expect(movedAppHref('/app/notes', 'notes', 'journal')).toBe('/app/journal');
    expect(
      movedAppHref(
        '/app/notes/tasks/runs?task=daily-digest#/a%2Fb',
        'notes',
        'journal',
      ),
    ).toBe('/app/journal/tasks/runs?task=daily-digest#/a%2Fb');
    expect(movedAppHref('/app/notes#/drafts', 'notes', 'journal')).toBe(
      '/app/journal#/drafts',
    );
  });

  it('leaves addresses of other Apps alone', () => {
    expect(movedAppHref('/app/notes-archive', 'notes', 'journal')).toBeNull();
    expect(movedAppHref('/agent', 'notes', 'journal')).toBeNull();
  });
});
