/** An App's tasks and runs as Connect writes them: a false, a zero and an
 * empty text are left out, and a `uint64` is a string. */
import { describe, expect, it } from 'vitest';
import {
  platformRunError,
  readAppTasks,
  readStartedRun,
  readTaskRun,
  readAppRuns,
  readTaskRuns,
  runDuration,
} from '../app/core/tasks';

describe('tasks and their runs', () => {
  it('read with what the answer leaves out', () => {
    expect(readAppTasks({})).toEqual({
      available: false,
      concurrency: 0,
      queued: 0,
      running: 0,
      tasks: [],
    });
    const { tasks } = readAppTasks({
      available: true,
      tasks: [
        { name: 'water', cron: [{ name: 'dawn', schedule: '0 5 * * *' }] },
        { title: 'Nameless' },
        // Off: the address would lead nowhere.
        { name: 'weigh', title: 'Weigh', webhookPath: '/api/x' },
        { name: 'sow', webhook: true, webhookPath: '/api/y' },
      ],
    });
    expect(
      tasks.map(({ name, title, webhookPath }) => [name, title, webhookPath]),
    ).toEqual([
      ['water', 'water', null],
      ['weigh', 'Weigh', null],
      ['sow', 'sow', '/api/y'],
    ]);
    expect(tasks[0].schedules).toEqual([
      { name: 'dawn', schedule: '0 5 * * *', nextRun: null },
    ]);
  });

  it('say which App they are of, and leave out one of none', () => {
    const run = { id: 'r1', task: 'water', status: 'queued' };
    const page = readAppRuns({
      runs: [
        { appId: 'a1', appSlug: 'garden', appName: 'Garden', run },
        { run: { ...run, id: 'r2' } },
      ],
      nextCursor: 'c',
    });
    expect(page).toMatchObject({
      items: [
        {
          id: 'r1',
          status: 'queued',
          app: { id: 'a1', slug: 'garden', name: 'Garden' },
        },
      ],
      nextCursor: 'c',
    });
    expect(page.items).toHaveLength(1);
  });

  it('keep an output that is false, zero or empty', () => {
    const run = (output: unknown) =>
      readTaskRun({
        run: { summary: { id: 'r1', status: 'succeeded' }, output },
      }).output;
    expect([run(false), run(0), run(''), run(undefined)]).toEqual([
      false,
      0,
      '',
      null,
    ]);
  });

  it('tell each try of a step from the others', () => {
    const { attempts, durationMs } = readTaskRun({
      run: {
        summary: { id: 'r1', status: 'failed', durationMs: '4200' },
        steps: [
          { name: 'fetch', status: 'failed', attempt: 1 },
          { name: 'fetch', status: 'succeeded', attempt: 2 },
          { seq: 1, name: 'store', status: 'running' },
        ],
      },
    });
    expect(durationMs).toBe(4200);
    expect(attempts.map(({ key, status }) => [key, status])).toEqual([
      ['0-1', 'failed'],
      ['0-2', 'succeeded'],
      ['1-1', 'running'],
    ]);
  });

  it('are refused when the answer has none', () => {
    expect(() => readTaskRun({})).toThrow('sent no run');
    expect(() => readStartedRun({})).toThrow('sent no run');
    expect(readTaskRuns({ runs: [{ task: 'water' }] })).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("know the platform's own errors from the App's", () => {
    expect(platformRunError('Run timed out after 1 minute')).toEqual({
      kind: 'timedOut',
      minutes: 1,
    });
    expect(platformRunError('Canceled by the gardener')).toBeNull();
  });

  it('write how long they took', () => {
    expect(
      [840, 3_200, 9_960, 59_700, 125_000, 3_900_000].map(runDuration),
    ).toEqual(['840ms', '3.2s', '10s', '1m 0s', '2m 5s', '1h 5m']);
  });
});
