import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ run: vi.fn<() => Promise<unknown>>() }));
vi.mock('./client', () => ({
  platformClient: () => ({ apps: { cron: { run: mocks.run } } }),
}));
vi.mock('./config', () => ({
  configPath: () => 'config.json',
  resolveCredential: async () => ({}),
}));

import { parseCronCommand, runCron } from './cron';

const parse = (...args: string[]) =>
  parseCronCommand(['app', 'cron', ...args], 0);

describe('hatch app cron arguments', () => {
  it('maps a run and waits longer than the backend may take', () => {
    expect(parse('run', 'tracker', 'nightly', '--json')).toMatchObject({
      action: 'run',
      id: 'tracker',
      job: 'nightly',
      json: true,
      timeoutMs: 360_000,
    });
  });

  it('maps the history filters', () => {
    expect(
      parse(
        ...'runs tracker --job nightly --limit 5 --cursor 01run'.split(' '),
      ),
    ).toMatchObject({
      action: 'runs',
      id: 'tracker',
      job: 'nightly',
      limit: 5,
      cursor: '01run',
      timeoutMs: 30_000,
    });
  });

  it('rejects unusable arguments locally', () => {
    const cases: [RegExp, string[]][] = [
      [/app cron run or/, ['start', 'a']],
      [/cron job name/, ['run', 'a']],
      [/cron job name/, ['run', 'a', 'nightly', 'extra']],
      [/--limit applies only to app cron runs/, ['run', 'a', 'b', '--limit=1']],
      [/--job/, ['runs', 'a', 'nightly']],
      [/--job/, ['runs', 'a', '--job', '']],
      [/--limit/, ['runs', 'a', '--limit', '0']],
      [/--limit/, ['runs', 'a', '--limit', '201']],
      [/--cursor/, ['runs', 'a', '--cursor', '']],
    ];
    for (const [message, args] of cases)
      expect(() => parse(...args)).toThrow(
        expect.objectContaining({
          code: 'invalid_arguments',
          message: expect.stringMatching(message),
        }),
      );
  });
});

describe('hatch app cron run', () => {
  afterEach(() => vi.restoreAllMocks());

  const run = {
    id: '01run',
    job: 'nightly',
    trigger: 'manual',
    ok: false,
    status: null,
    target: null,
    detail: 'The backend did not answer.',
    durationMs: 5,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const start = (...flags: string[]) =>
    runCron(
      ['app', 'cron', 'run', 'tracker', 'nightly', ...flags],
      0,
      new AbortController().signal,
    );

  it('exits 6 with the recorded run when the job failed', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    mocks.run.mockResolvedValue(run);
    const failure = { code: 'cron_run_failed', exitCode: 6, details: { run } };
    await expect(start()).rejects.toMatchObject(failure);
    expect(out).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('01run'),
    );
    out.mockClear();
    // The error envelope must stay the only JSON document on stdout.
    await expect(start('--json')).rejects.toMatchObject(failure);
    expect(out).not.toHaveBeenCalled();
  });
});
