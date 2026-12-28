/**
 * `app.actions`: what a manifest may declare, and the rules every client
 * follows with it (`docs/app-actions.md`). The clients run the shared cases
 * in `clients/phone-core/fixtures/app-actions` in their own languages; the two
 * functions here are those rules in TypeScript, so that a case cannot say
 * something the rules do not.
 */
import { describe, expect, it } from 'vitest';
import answers from '../../../clients/phone-core/fixtures/app-actions/answers.json' with { type: 'json' };
import filled from '../../../clients/phone-core/fixtures/app-actions/values.json' with { type: 'json' };
import {
  appActionsSchema,
  listAppActions,
  type AppActionInput,
  type AppActionInputType,
} from '../../../packages/hatch-manifest/src/app-actions';
import { sourceManifestSchema } from '../../../packages/hatch-manifest/src/app-schema';

type Json = Record<string, unknown>;

const manifest = (actions: unknown, native: unknown) => ({
  id: 'garden',
  name: 'Garden',
  capabilities: { frontend: true },
  app: { entry: 'app/main.tsx', runtime: 'native', native, actions },
});

describe('app.actions', () => {
  it('keeps the order of actions and inputs in lists', () => {
    // jsonb would put the shorter names first.
    const declared = appActionsSchema.parse({
      'log-water': {
        title: 'Log water',
        icon: 'droplet',
        inputs: {
          millilitres: { type: 'number', title: 'Amount', default: 250 },
          at: { type: 'date', title: 'Time', default: 'now' },
        },
      },
      next: { title: 'When do I water next?' },
    });
    expect(listAppActions(declared)).toEqual([
      {
        name: 'log-water',
        title: 'Log water',
        icon: 'droplet',
        inputs: [
          {
            name: 'millilitres',
            type: 'number',
            title: 'Amount',
            default: 250,
          },
          { name: 'at', type: 'date', title: 'Time', default: 'now' },
        ],
      },
      { name: 'next', title: 'When do I water next?', inputs: [] },
    ]);
  });

  const text = { type: 'text', title: 'Note' };
  const choice = { type: 'choice', title: 'Drink', options: ['Tea', 'Water'] };
  it.each([
    ['a name in capitals', { LogWater: { title: 'Log' } }, /action name/],
    [
      'two inputs of one type',
      { a: { title: 'A', inputs: { b: text, c: text } } },
      /at most one input of each type/,
    ],
    [
      'an input name with a hyphen',
      { a: { title: 'A', inputs: { 'b-c': text } } },
      /input name/,
    ],
    [
      'a default outside the options',
      { a: { title: 'A', inputs: { b: { ...choice, default: 'Milk' } } } },
      /one of the options/,
    ],
    [
      'an option twice',
      {
        a: {
          title: 'A',
          inputs: { b: { ...choice, options: ['Tea', 'Tea'] } },
        },
      },
      /repeat an option/,
    ],
    [
      'a fixed date as default',
      {
        a: {
          title: 'A',
          inputs: { b: { type: 'date', title: 'B', default: '2026-12-26' } },
        },
      },
      /now/,
    ],
    [
      'options of a text',
      { a: { title: 'A', inputs: { b: { ...text, options: ['x'] } } } },
      /options/,
    ],
    ['an unknown icon', { a: { title: 'A', icon: 'dragon' } }, /glance icons/],
    ['a title of two lines', { a: { title: 'A\nB' } }, /one line/],
    [
      '21 actions',
      Object.fromEntries(
        Array.from({ length: 21 }, (_, i) => [`a${i}`, { title: 'A' }]),
      ),
      /at most 20 actions/,
    ],
  ])('rejects %s', (_name, actions, message) => {
    expect(appActionsSchema.safeParse(actions).error?.message).toMatch(message);
  });

  it('needs the capability, and `siri` is not it', () => {
    const actions = { water: { title: 'Water' } };
    expect(
      sourceManifestSchema.safeParse(manifest(actions, ['actions'])).success,
    ).toBe(true);
    for (const native of [undefined, [], ['widget'], ['siri']]) {
      expect(
        sourceManifestSchema.safeParse(manifest(actions, native)).error
          ?.message,
      ).toMatch(/app\.actions needs the native capability/);
    }
    // Without actions a manifest from before them deploys as it did.
    expect(
      sourceManifestSchema.parse(manifest(undefined, ['siri'])).app?.native,
    ).toEqual([]);
  });
});

const TYPES = ['text', 'number', 'date', 'choice'] as const;

/** "Filling the inputs" in `docs/app-actions.md`. */
function fill(
  inputs: AppActionInput[],
  given: Partial<Record<AppActionInputType, string | number>>,
  now: string,
) {
  const values: Record<string, string | number> = {};
  const ask: string[] = [];
  for (const input of inputs) {
    const value = given[input.type];
    if (value === undefined || value === '') {
      if (input.default === undefined) ask.push(input.name);
      else values[input.name] = input.type === 'date' ? now : input.default;
    } else if (
      input.type === 'choice' &&
      !input.options.includes(String(value))
    )
      ask.push(input.name);
    else values[input.name] = value;
  }
  const taken = new Set(inputs.map((input) => input.type));
  const unused = TYPES.filter(
    (type) => given[type] !== undefined && !taken.has(type),
  );
  return { values, ask, unused };
}

/** "The answer" in `docs/app-actions.md`. */
function read(app: string, open: boolean, done: Json) {
  const cut = (value: string) => [...value].slice(0, 300).join('');
  const { say, value, error } = done;
  const tooMuch = { error: `${app} returned too much.` };
  if (done.ok === true) {
    const shown = typeof say === 'string' && say ? cut(say) : null;
    const result = typeof value === 'string' ? value : (shown ?? '');
    return new TextEncoder().encode(result).length > 64 * 1024
      ? tooMuch
      : { say: shown, value: result };
  }
  const { code, message } = (error ?? {}) as Json;
  if (code === 'value_too_large') return tooMuch;
  if (code === 'unknown_action' && open)
    return { error: `Reopen ${app} to use this action.` };
  return {
    error:
      code === 'failed' && typeof message === 'string' && cut(message).trim()
        ? cut(message)
        : `${app} could not do this.`,
  };
}

/** Writes out the `repeat`s of a case. */
const written = (value: unknown): unknown => {
  if (typeof value !== 'object' || value === null) return value;
  const { repeat } = value as { repeat?: { of: string; times: number } };
  if (repeat) return repeat.of.repeat(repeat.times);
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, written(item)]),
  );
};

describe('the shared cases', () => {
  const actions = filled.actions as unknown as Record<string, AppActionInput[]>;

  it('use declarations a manifest can hold', () => {
    const declared = Object.fromEntries(
      Object.entries(actions).map(([name, inputs]) => [
        name,
        {
          title: name,
          inputs: Object.fromEntries(
            inputs.map(({ name: input, ...rest }) => [input, rest]),
          ),
        },
      ]),
    );
    expect(
      listAppActions(appActionsSchema.parse(declared)).map(
        (action) => action.inputs,
      ),
    ).toEqual(Object.values(actions));
  });

  it.each(filled.cases)('fill: $name', ({ action, given, expected }) => {
    expect(fill(actions[action], given, filled.now)).toEqual(expected);
  });

  it.each(answers.cases)('answer: $name', ({ open, done, expected }) => {
    expect(read('Garden', open, written(done) as Json)).toEqual(
      written(expected),
    );
  });
});
