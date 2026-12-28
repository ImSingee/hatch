import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runData } from './data';

const dataTable = vi.hoisted(() =>
  vi.fn<(request: { body: unknown }) => Promise<unknown>>(),
);
vi.mock('./client', () => ({
  platformClient: () => ({ apps: { dataTable } }),
}));

let workdir: string;
const run = (...args: string[]) =>
  runData(
    ['app', 'data-table', ...args, '--workdir', workdir],
    0,
    new AbortController().signal,
  );

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'hatch-data-'));
  vi.stubEnv('HATCH_CLI_URL', 'https://hatch.example.test');
  vi.stubEnv('HATCH_CLI_API_KEY', 'unused');
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  dataTable.mockReset().mockResolvedValue({});
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(workdir, { recursive: true });
});

it.each([
  [
    ['get', 'a1', '--table', 'notes', '--id', 'r1'],
    { action: 'get', table: 'notes', id: 'r1' },
  ],
  [
    ['get', 'a1', '--table', 'notes', '--id', 'r1', '--field', 'body'],
    { action: 'get', table: 'notes', id: 'r1', field: 'body' },
  ],
  [['inspect', 'a1', '--names-only'], { action: 'inspect', namesOnly: true }],
  [['migrations', 'a1'], { action: 'migrations' }],
  [
    ['migrations', 'a1', '--limit', '20', '--cursor', '7'],
    { action: 'migrations', limit: 20, cursor: '7' },
  ],
])('maps data-table %j', async (args, body) => {
  await run(...args);
  expect(dataTable).toHaveBeenCalledWith({ params: { id: 'a1' }, body });
});

it('adds --max-value-chars to the input file, which may set it instead', async () => {
  await writeFile(join(workdir, 'q.json'), '{"table":"notes"}');
  await run('query', 'a1', '--file', 'q.json', '--max-value-chars', '200');
  expect(dataTable.mock.lastCall![0].body).toEqual({
    action: 'query',
    table: 'notes',
    maxValueChars: 200,
  });
  await writeFile(join(workdir, 'q.json'), '{"maxValueChars":50}');
  await expect(
    run('query', 'a1', '--file', 'q.json', '--max-value-chars', '200'),
  ).rejects.toMatchObject({ code: 'invalid_input' });
});

it.each([
  [['get', 'a1', '--id', 'r1'], '--table'],
  [['get', 'a1', '--table', 'notes'], '--id'],
  [['inspect', 'a1', '--table', 'notes', '--names-only'], '--names-only'],
  [['migrations', 'a1', '--limit', '0'], '--limit'],
  [['migrations', 'a1', '--cursor', 'abc'], '--cursor'],
  [['query', 'a1', '--file', '-', '--max-value-chars', '5'], '--max-value'],
  [['inspect', 'a1', '--max-value-chars', '50'], '--max-value-chars'],
])('refuses data-table %j before any request', async (args, named) => {
  await expect(run(...args)).rejects.toMatchObject({
    message: expect.stringContaining(named),
  });
  expect(dataTable).not.toHaveBeenCalled();
});
