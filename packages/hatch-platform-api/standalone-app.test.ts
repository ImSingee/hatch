import { describe, expect, it } from 'vitest';
import originVectors from '../hatch-platform-ui/origin-vectors.json' with { type: 'json' };
import {
  bundleIdProblem,
  instanceOrigin,
  parseAppConfig,
} from './standalone-app';
import vectors from './standalone-app-vectors.json' with { type: 'json' };

type Json = Record<string, unknown>;

/** `base` with each path of `set` replaced, or removed when null. */
function changed(set: Json): string {
  const config = structuredClone(vectors.base) as Json;
  for (const [path, value] of Object.entries(set)) {
    const keys = path.split('.');
    const last = keys.pop()!;
    const parent = keys.reduce((object, key) => object[key] as Json, config);
    if (value === null) delete parent[last];
    else parent[last] = value;
  }
  return JSON.stringify(config);
}

describe('hatch-app.json', () => {
  it.each(vectors.vectors)('$set is valid: $valid', ({ set, valid }) => {
    let problem = '';
    try {
      parseAppConfig(changed(set));
    } catch (error) {
      problem = (error as Error).message;
    }
    expect(problem).toMatch(valid ? /^$/ : /^hatch-app\.json: /);
  });

  // The app itself reads only `app`; these the build alone refuses.
  it.each([
    [{ name: '' }, 'name'],
    [{ name: 'Two\nlines' }, 'name'],
    [{ icon: '../icon.png' }, 'icon'],
    [{ icon: 'icon.jpg' }, 'icon'],
    [{ 'ios.bundleId': 'todo' }, 'ios.bundleId'],
    [{ ios: null }, 'ios'],
  ])('refuses %j and names the field', (set, field) => {
    expect(() => parseAppConfig(changed(set))).toThrow(
      `hatch-app.json: ${field} `,
    );
  });

  it('takes only a bundle id of one’s own', () => {
    expect(bundleIdProblem('com.Example-1.todo')).toBeNull();
    for (const id of [
      'todo',
      'com..todo',
      'com.example.todo.',
      'com.example.to_do',
      '1com.example.todo',
      '-com.example',
      'app.hatch',
      'app.hatch.mobile',
      'APP.Hatch.todo',
      `com.${'a'.repeat(130)}`,
    ])
      expect([id, bundleIdProblem(id)]).not.toEqual([id, null]);
    expect(bundleIdProblem('app.hatching.todo')).toBeNull();
  });

  it('writes an origin as the hosts do', () => {
    const taken = originVectors.vectors.filter(({ origin }) => origin);
    expect(taken.map(({ input }) => instanceOrigin(input))).toEqual(
      taken.map(({ origin }) => origin),
    );
    for (const input of [
      'http://192.168.1.4',
      'https://a.example/x',
      'a.example',
    ])
      expect([input, instanceOrigin(input)]).toEqual([input, null]);
  });
});
