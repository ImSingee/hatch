/**
 * The platform UI checked and tested with NSH itself, in a copy laid out as
 * `pnpm platform-ui:prepare` lays it out (signed out): both entries
 * type-check, and its NSH tests (`app/*.test.tsx`) pass.
 * Skipped where `nsh` is not installed (not on `PATH`, `~/.local/bin` or
 * `~/.nsh/bin`), except in CI, which installs the pinned release; set
 * `NSH_BIN` (or the platform's `HATCH_NSH_BIN`) to use another binary.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PLATFORM_UI_ROOT, preparePlatformUi } from '../scripts/prepare';

const configured = process.env.NSH_BIN || process.env.HATCH_NSH_BIN;
const nsh = configured
  ? path.resolve(configured)
  : [
      ...(process.env.PATH ?? '')
        .split(path.delimiter)
        .map((directory) => path.resolve(directory || '.', 'nsh')),
      path.join(os.homedir(), '.local/bin/nsh'),
      path.join(os.homedir(), '.nsh/bin/nsh'),
    ].find((candidate) => {
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return fs.statSync(candidate).isFile();
      } catch {
        return false;
      }
    });

/** Runs `nsh`: `ok` and its output when it succeeds, else `exit <status>`
 * and its output. */
function run(args: string[], cwd: string): string {
  const result = spawnSync(nsh as string, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 240_000,
  });
  const output = `${result.stdout}\n${result.stderr}`;
  return result.status === 0
    ? `ok\n${output}`
    : `exit ${result.status}\n${output}`;
}

/** The committed sources in a fresh root: no prepared files, no signed-in
 * dev instance. */
function copy(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hatch-platform-ui-'));
  for (const entry of ['app', 'locales', 'package.json'])
    fs.cpSync(path.join(PLATFORM_UI_ROOT, entry), path.join(root, entry), {
      recursive: true,
      filter: (source) =>
        !/(^|[/\\])(\.nsh|tsconfig\.json|instance\.gen\.ts|push-opened\.gen\.ts|link-open\.gen\.ts|announcements\.gen\.ts)$/.test(
          source,
        ),
    });
  preparePlatformUi(root);
  return root;
}

if (!nsh && process.env.CI)
  throw new Error('nsh is not installed; CI must install the pinned NSH.');

describe.skipIf(!nsh)('platform UI with NSH', () => {
  const root = nsh ? copy() : '';
  afterAll(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it('type-checks the built-in bundle and the dev harness', () => {
    expect(run(['check', 'app/main.tsx'], root)).toMatch(/^ok\n/);
    expect(run(['check', 'app/dev.tsx'], root)).toMatch(/^ok\n/);
  }, 240_000);

  it('passes its NSH tests', () => {
    expect(run(['test', 'app/agent.test.tsx'], root)).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
    expect(run(['test', 'app/chat-files.test.tsx'], root)).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
    expect(run(['test', 'app/apps.test.tsx'], root)).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
    expect(run(['test', 'app/desk.test.tsx'], root)).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
    expect(run(['test', 'app/me.test.tsx'], root)).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
    expect(run(['test', 'app/instances.test.tsx'], root)).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
    expect(run(['test', 'app/standalone.test.tsx'], root)).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
    expect(run(['test', 'app/web.test.tsx'], root)).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
    expect(run(['test', 'app/dev.test.tsx'], root)).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
    expect(run(['test', 'app/announcements.test.tsx'], root)).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
    expect(run(['test', 'app/language.test.tsx'], root)).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
    expect(run(['test', 'app/notifications.test.tsx'], root)).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 480_000);
});
