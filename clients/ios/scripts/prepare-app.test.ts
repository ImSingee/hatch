import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { AppConfig } from '../../../packages/hatch-platform-api/standalone-app';
import { appInfo, appProject, withoutHealth } from './prepare-app';

type Json = Record<string, unknown>;

describe('the project of such an app', () => {
  const config: AppConfig = {
    version: 1,
    app: {
      origin: 'https://hatch.example.com',
      id: '4f1c',
      slug: 'todo',
      name: 'Todo',
    },
    name: 'To $do',
    icon: 'icon.png',
    native: [],
    ios: { bundleId: 'com.example.todo' },
  };
  const project = appProject(config, '202612250000');

  it('keeps nothing of Hatch’s identity in what it ships', () => {
    const hatch = parse(
      readFileSync(new URL('../project.yml', import.meta.url), 'utf8'),
    ) as {
      settings: Settings;
      targets: Record<string, { settings: Settings }>;
    };
    type Settings = { base: Json; configs: Record<string, Json> };
    const made = project as unknown as typeof hatch;
    let replaced = 0;
    const kept: string[] = [];
    const check = (own: Settings, of: Settings | undefined, where: string) => {
      for (const configuration of ['Release', 'Debug']) {
        const settings = { ...own.base, ...own.configs?.[configuration] };
        for (const [key, value] of Object.entries(settings)) {
          const names =
            String(value).startsWith('app.hatch') ||
            ['HATCH_DISPLAY_NAME', 'HATCH_URL_SCHEME'].includes(key);
          if (!names) continue;
          replaced += 1;
          const next = of?.configs?.[configuration]?.[key];
          if (next === undefined || /hatch\b(?!_)/.test(String(next)))
            kept.push(`${where} ${configuration} ${key}`);
        }
      }
    };
    check(hatch.settings, made.settings, 'project');
    for (const [name, target] of Object.entries(hatch.targets))
      if (name !== 'HatchTests')
        check(target.settings, made.targets[name]?.settings, name);
    expect(kept).toEqual([]);
    expect(replaced).toBeGreaterThan(10);
  });

  it('asks for HealthKit only where the App uses it', () => {
    const settings = (native: string[]) =>
      appProject({ ...config, native }, '1').targets.Hatch.settings.base;
    expect(settings(['alarm'])).toMatchObject({
      HATCH_HEALTH: 'NO',
      CODE_SIGN_ENTITLEMENTS: 'build/app/Hatch.entitlements',
    });
    expect(settings(['health'])).not.toHaveProperty('HATCH_HEALTH');
    expect(settings(['health'])).not.toHaveProperty('CODE_SIGN_ENTITLEMENTS');
    const hatch = readFileSync(
      new URL('../App/Hatch.entitlements', import.meta.url),
      'utf8',
    );
    const keys = (text: string) =>
      [...text.matchAll(/<key>(.+?)<\/key>/g)].map(([, key]) => key);
    expect(keys(withoutHealth(hatch))).toEqual(
      keys(hatch).filter((key) => key !== 'com.apple.developer.healthkit'),
    );
  });

  it('declares background sound for an App that plays only', () => {
    const plist = readFileSync(
      new URL('../App/Info.plist', import.meta.url),
      'utf8',
    );
    const modes = (native: string[]) =>
      /<key>UIBackgroundModes<\/key>\s*<array>([^]*?)<\/array>/
        .exec(appInfo(plist, native))![1]
        .match(/\w+(?=<\/string>)/g);
    expect(modes(['alarm', 'media'])).toEqual(['audio', 'fetch']);
    expect(modes(['alarm'])).toEqual(['fetch']);
  });

  it('gives a Debug build ids of its own and keeps a $ in the name', () => {
    const { Release, Debug } = project.targets.Hatch.settings.configs;
    expect(Release).toEqual({
      PRODUCT_BUNDLE_IDENTIFIER: 'com.example.todo',
      HATCH_DISPLAY_NAME: 'To $(HATCH_DOLLAR)do',
      HATCH_URL_SCHEME: 'com.example.todo',
    });
    expect(Debug.PRODUCT_BUNDLE_IDENTIFIER).toBe('com.example.todo.dev');
  });
});
