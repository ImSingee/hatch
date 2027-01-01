/**
 * Every language has every key, with the same placeholders, and every key
 * the screens read exists: NSH shows a missing one as `<locale>.<key>`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..');
const LOCALES = path.join(ROOT, 'locales');
/** Values that stay the same in every language: product names, and
 * formats made only of placeholders and symbols. */
const SAME_EVERYWHERE = new Set([
  'delivery.app',
  'delivery.topic',
  'delivery.url',
  'account.homepage.page.agent',
  'agent.title',
  'app.name',
  'appAi.title',
  'appApi.title',
  'appDetails.id',
  'appReach.webhook',
  'appWebhook.title',
  'chat.modelChoice',
  'chat.modelWithLevel',
  'chat.size',
  'chat.sizeKilobytes',
  'chat.sizeBytes',
  'chat.step.url',
  'notifications.destination.agent',
  'notifications.destination.app',
  'notifications.fact.id',
  'notifications.httpStatus',
  'runner.title',
  'tailscale.title',
  'tasks.trigger.app',
  'tasks.trigger.webhook',
  'web.agent.header.apps.one',
  'web.agentRunner.runners.id',
  'web.agentRunner.runs.runner',
  'web.api.title',
  'web.appManage.appId',
  'web.appManage.section.ai',
  'web.appManage.section.api',
  'web.appManage.section.webhook',
  'web.appManage.slug',
  'web.backends.column.app',
  'web.dock.label',
  'web.library.groupByName',
  'web.nav.agent',
  'web.notifications.apns.column.app',
  'web.notifications.destinationType.app',
  'web.notifications.destinationType.webhook',
  'web.notifications.detail.id',
  'web.notifications.format.markdown',
  'web.notifications.outcome.http',
  'web.ops.ai.title',
  'web.ops.appAccess.kind.rpc',
  'web.ops.appAccess.kind.webhook',
  'web.runTrigger.app',
  'web.runTrigger.webhook',
  'web.settings.agentRunner.label',
  'web.settings.tailscale.label',
]);

type Tree = { [key: string]: string | Tree };

function flatten(tree: Tree, prefix = ''): Map<string, string> {
  const keys = new Map<string, string>();
  for (const [name, value] of Object.entries(tree)) {
    const key = prefix ? `${prefix}.${name}` : name;
    if (typeof value === 'string') keys.set(key, value);
    else for (const [inner, text] of flatten(value, key)) keys.set(inner, text);
  }
  return keys;
}

const placeholders = (text: string) =>
  [...text.matchAll(/%\{(\w+)\}/g)].map((match) => match[1]).sort();

const catalog = (file: string) =>
  flatten(
    JSON.parse(fs.readFileSync(path.join(LOCALES, file), 'utf8')) as Tree,
  );

describe('locales', () => {
  const english = catalog('en.json');
  const others = fs
    .readdirSync(LOCALES)
    .filter((file) => file.endsWith('.json') && file !== 'en.json');

  it('translate every key with the same placeholders', () => {
    expect(others).toContain('zh-CN.json');
    for (const file of others) {
      const translated = catalog(file);
      expect({ file, keys: [...translated.keys()].sort() }).toEqual({
        file,
        keys: [...english.keys()].sort(),
      });
      for (const [key, text] of english) {
        const other = translated.get(key) as string;
        expect({ key, placeholders: placeholders(other) }).toEqual({
          key,
          placeholders: placeholders(text),
        });
        expect({ key, empty: other.trim() === '' }).toEqual({
          key,
          empty: false,
        });
        expect({
          key,
          untranslated: other === text && !SAME_EVERYWHERE.has(key),
        }).toEqual({ key, untranslated: false });
      }
    }
  });

  it('have every key the screens read, and no other', () => {
    const used = new Set<string>();
    const files = fs
      .readdirSync(path.join(ROOT, 'app'), {
        recursive: true,
        withFileTypes: true,
      })
      .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name));
    for (const entry of files) {
      const text = fs.readFileSync(
        path.join(entry.parentPath, entry.name),
        'utf8',
      );
      for (const match of text.matchAll(/\bt\(\s*'([\w.]+)'/g))
        used.add(match[1]);
    }
    expect(used.size).toBeGreaterThan(10);
    expect([...used].filter((key) => !english.has(key))).toEqual([]);
    expect([...english.keys()].filter((key) => !used.has(key))).toEqual([]);
  });
});
