import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { nameResource, prepare } from './prepare-app';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'hatch-android-app-'));
  const png = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(png);
  png.writeUInt32BE(512, 16);
  png.writeUInt32BE(512, 20);
  writeFileSync(path.join(dir, 'icon.png'), png);
  vi.spyOn(console, 'log').mockReturnValue();
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const config = {
  version: 1,
  app: {
    origin: 'https://hatch.example.com',
    id: '4f1c',
    slug: 'todo',
    name: 'Todo',
  },
  name: 'To do',
  icon: 'icon.png',
  native: ['alarm'],
  android: { applicationId: 'com.example.todo' },
};
const made = (change: object, now = new Date('2026-12-26T00:00:00Z')) => {
  writeFileSync(
    path.join(dir, 'hatch-app.json'),
    JSON.stringify({ ...config, ...change }),
  );
  prepare(dir, dir, now);
  const file = (name: string) =>
    readFileSync(path.join(dir, 'build/app', name), 'utf8');
  return {
    build: JSON.parse(file('build.json')),
    asset: JSON.parse(file('assets/hatch-app.json')),
    names: ['release', 'debug'].map((type) =>
      file(`res/${type}/values/app_name.xml`),
    ),
  };
};

it('names the app for the build, with a higher version code each time', () => {
  const first = made({});
  expect(first.build).toMatchObject({
    applicationId: 'com.example.todo',
    debugOnly: false,
  });
  expect(first.asset).toEqual(config);
  expect(first.names).toEqual([
    nameResource('To do'),
    nameResource('To do Dev'),
  ]);

  const later = made({}, new Date('2026-12-26T00:01:00Z')).build.versionCode;
  expect(later).toBeGreaterThan(first.build.versionCode);
  // What Android takes at most.
  expect(later).toBeLessThan(2_100_000_000);
});

it('keeps an app of a plain http instance to Debug builds', () => {
  const app = { ...config.app, origin: 'http://localhost:3000' };
  expect(made({ app }).build.debugOnly).toBe(true);
});

it('takes the permissions of a server only where the App has one', () => {
  expect(made({}).build.deviceHttp).toBe(false);
  expect(made({ native: ['alarm', 'device-http'] }).build.deviceHttp).toBe(
    true,
  );
});

it('asks for health data only where the App uses it', () => {
  expect(made({}).build.health).toBe(false);
  expect(made({ native: ['alarm', 'health'] }).build.health).toBe(true);
});

it('refuses a folder made for an iPhone alone, and writes nothing', () => {
  const ios = { bundleId: 'com.example.todo' };
  expect(() => made({ android: undefined, ios })).toThrow('--android-app-id');
  expect(existsSync(path.join(dir, 'build'))).toBe(false);
});

it('writes a name Android reads back as it is', () => {
  // Checked with aapt2: this value is `@"To  do" & <b> \n 'x' $1 %s 待办`.
  expect(nameResource(`@"To  do" & <b> \\n 'x' $1 %s 待办`)).toContain(
    `>"@\\"To  do\\" &amp; &lt;b&gt; \\\\n 'x' $1 %s 待办"</string>`,
  );
});
