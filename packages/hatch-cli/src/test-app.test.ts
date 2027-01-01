import { describe, expect, it } from 'vitest';
import { CliError } from './error';
import { linkUrl, parseTestAppCommand, testAppPage } from './test-app';

const parse = (...args: string[]) =>
  parseTestAppCommand(['app', 'test', ...args], 0);

describe('hatch app test arguments', () => {
  it('maps the App, slug and lifetime to the request', () => {
    expect(
      parse('create', 'notes', '--slug', 'notes-try', '--expires-in', '2h'),
    ).toMatchObject({
      operation: 'create',
      id: 'notes',
      slug: 'notes-try',
      ttlSeconds: 7200,
    });
    expect(parse('create', 'notes').ttlSeconds).toBeUndefined();
    expect(parse('extend', 'notes-test', '--expires-in=7d')).toMatchObject({
      id: 'notes-test',
      ttlSeconds: 604_800,
    });
    expect(parse('list', '--json')).toMatchObject({
      id: undefined,
      json: true,
    });
    expect(parse('link', 'notes-test', '--platform', 'ios')).toMatchObject({
      operation: 'link',
      id: 'notes-test',
      platform: 'ios',
    });
    // Deleting waits for a release in progress.
    expect(parse('delete', 'notes-test', '--yes').timeoutMs).toBe(300_000);
  });

  it('pages through a list to its end', () => {
    const apps = ['b', 'd', 'a', 'c'].map((id) => ({ id }));
    const first = testAppPage(apps, { limit: 3 });
    expect(first).toEqual({
      apps: [{ id: 'd' }, { id: 'c' }, { id: 'b' }],
      nextCursor: 'b',
    });
    expect(testAppPage(apps, { limit: 3, cursor: 'b' })).toEqual({
      apps: [{ id: 'a' }],
      nextCursor: null,
    });
  });

  it('links to the name the browser of a Run knows the platform by', () => {
    const run = {
      HATCH_CLI_URL: 'http://app:3700',
      HATCH_CLI_BROWSER_URL: 'http://hatch.localhost:3700',
    };
    const path = '/api/app-preview/t?platform=ios';
    expect(linkUrl(path, 'http://app:3700', run)).toBe(
      `http://hatch.localhost:3700${path}`,
    );
    // A logged-in profile of another platform is not that one.
    expect(linkUrl(path, 'https://hatch.test', run)).toBe(
      `https://hatch.test${path}`,
    );
  });

  it('rejects unusable input locally, naming the flag', () => {
    const cases: [RegExp, string[]][] = [
      [/Use app test create/, ['drop', 'notes']],
      [/exactly one App/, ['create']],
      [/exactly one App/, ['delete', 'a', 'b', '--yes']],
      [/at most one App/, ['list', 'a', 'b']],
      [/--slug must be lowercase/, ['create', 'notes', '--slug', 'Notes']],
      [/--expires-in must be/, ['create', 'notes', '--expires-in', '9m']],
      [/--expires-in must be/, ['create', 'notes', '--expires-in', '8d']],
      [/--expires-in must be/, ['create', 'notes', '--expires-in', '24']],
      [/--limit must be/, ['list', '--limit', '0']],
      [/--cursor must be/, ['list', '--cursor', 'a b']],
      [/--limit is not a flag/, ['create', 'notes', '--limit', '2']],
      [/--platform must be one of/, ['link', 'notes-test', '--platform', 'tv']],
      [/exactly one App/, ['link']],
      [/--expires-in is required/, ['extend', 'notes-test']],
      [/pass --yes/, ['delete', 'notes-test']],
      [/--slug is not a flag/, ['extend', 'notes-test', '--slug', 'x']],
    ];
    for (const [message, args] of cases) {
      let thrown: unknown;
      try {
        parse(...args);
      } catch (error) {
        thrown = error;
      }
      expect({ args, thrown }).toMatchObject({
        args,
        thrown: expect.any(CliError),
      });
      expect((thrown as CliError).message).toMatch(message);
      expect((thrown as CliError).exitCode).toBe(2);
    }
  });
});
