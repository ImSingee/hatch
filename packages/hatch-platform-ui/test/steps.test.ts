/**
 * What an opened step shows, against the Web UI's own functions: the same
 * inputs, request and target for a call, and above all the same value kept
 * out of sight. Then what bounds a long text.
 */
import { describe, expect, it } from 'vitest';
import { isEditFileDetails } from '~agent/edit-file-details';
import type { ChatMessage } from '~components/agent/types';
import {
  expandNativeWebSearches,
  toolDetail,
  toolInputDetails,
  toolPicture as webToolPicture,
  toolRequestJson,
} from '~components/agent/types';
import {
  argumentInputs,
  argumentTarget,
  boundedText,
  grownText,
  keptText,
  MAX_STEP_TEXT,
  editDiff,
  requestJson,
  stepInputs,
  stepOutput,
  stepTarget,
  toolPicture,
} from '../app/core/steps';
import { storedItems } from '../app/core/transcript';
import type { Step } from '../app/core/transcript';
import type { JsonValue } from '../app/core/types';

const LONG = 'pnpm vitest run --project unit packages/hatch-platform-ui';
const CALLS: [string, JsonValue][] = [
  ['list_files', {}],
  ['list_files', { path: '' }],
  ['list_files', { path: 3 }],
  ['read_file', { path: 'app/main.tsx', offset: 40 }],
  ['edit_file', { path: 'a.ts', edits: [{ oldText: 'a', newText: 'b' }] }],
  ['write_file', { path: '', content: '' }],
  ['write_file', { path: 'notes.md', content: '# Beds\n\n- One' }],
  ['run_command', { purpose: 'Check\n the beds', command: LONG }],
  ['run_command', { command: 4 }],
  ['web_search', { query: 'peas', max_results: 5, include_domains: ['a.b'] }],
  ['web_search', { queries: ['beans', 'peas'], exclude_domains: ['a', 1] }],
  ['web_fetch', { url: 'https://example.test/a', extract_depth: 'basic' }],
  [
    'ask',
    {
      questions: [
        {
          prompt: 'Which beds?',
          allowMultiple: true,
          options: [{ label: 'North' }, { label: 'South' }, {}],
        },
        { prompt: 'When?' },
        { text: 'not a question' },
      ],
    },
  ],
  ['ask', { questions: [] }],
  ['report_deployed_apps', { app_ids: [' a1 ', '', 'a2'] }],
  ['get_app', { id: 'a1', path: 'x' }],
  ['query_app_kv', { action: 'set', key: 'k', value: 'hush' }],
  ['query_app_kv', { action: 'set', key: 'k', value: 'hush', secret: true }],
  ['query_app_kv', { action: 'set', key: 'k', value: 'hush', secret: null }],
  ['query_app_kv', { action: 'set', key: 'k', value: 'open', secret: false }],
  ['query_app_kv', { action: 'get', key: 'k' }],
  ['some_tool', 'not an object'],
  ['some_tool', ['a', 1, null]],
  ['some_tool', null],
];

describe("a call's inputs, as the Web shows them", () => {
  it.each(CALLS)('%s %j', (name, args) => {
    const translate = ((key: string) => key) as never;
    expect(requestJson(name, args)).toBe(toolRequestJson(name, args));
    expect(
      argumentInputs(name, args, 'agent.tool.input.selectMultiple').map(
        ({ field, value }) => [`agent.tool.input.${field}`, value],
      ),
    ).toEqual(
      (toolInputDetails(translate, name, args) ?? []).map((input) => [
        input.label,
        input.value,
      ]),
    );
    const target = argumentTarget(name, args);
    expect(target && { value: target.value, ellipsis: target.cut }).toEqual(
      toolDetail(name, args),
    );
  });

  it('never holds the value of a secret entry anywhere', () => {
    const args = { action: 'set', key: 'k', value: 'hush' };
    const shown = [
      requestJson('query_app_kv', args),
      stepInputs('query_app_kv', args, null, ''),
      stepTarget('query_app_kv', args, null),
      stepOutput('query_app_kv', args, null, true),
    ];
    expect(JSON.stringify(shown)).not.toContain('hush');
  });
});

/** A value as it comes over the wire, without its undefined members. */
const wire = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;

describe("a call's outcome", () => {
  const edit = {
    path: 'app/beds.ts',
    relativePath: '../../beds.ts',
    absolutePath: '/work/beds.ts',
    replacements: 1,
    diff: ' 1 a\n-2 b\n+2 c',
    patchOmitted: true,
  };

  it('is the change, for an edit that worked', () => {
    const args = { path: 'app/beds.ts' };
    const result = { isError: false, text: 'Edited.', details: edit };
    expect(stepOutput('edit_file', args, result, true)).toEqual({
      kind: 'diff',
      diff: edit.diff,
    });
    expect(stepTarget('edit_file', args, result)?.value).toBe('/work/beds.ts');
    expect(stepInputs('edit_file', args, result, '')).toEqual([
      { field: 'filePath', value: '/work/beds.ts' },
    ]);
    expect(
      stepOutput('edit_file', args, { ...result, isError: true }, true),
    ).toMatchObject({ kind: 'text', of: 'error', text: 'Edited.' });
  });

  it('takes the edits the Web takes', () => {
    for (const change of [
      {},
      { replacements: 0 },
      { absolutePath: undefined },
      { patch: 'p' },
      { patch: 'p', patchOmitted: undefined },
      { patchOmitted: undefined },
      { firstChangedLine: 0 },
      { firstChangedLine: 2, diffTruncated: true },
      { diffTruncated: 'yes' },
      { diff: undefined },
    ]) {
      const details = wire({ ...edit, ...change });
      expect({ change, shown: editDiff(details) !== undefined }).toEqual({
        change,
        shown: isEditFileDetails(details),
      });
    }
  });

  it('is left out for a file written in full, and named by its tool', () => {
    const ok = { isError: false, text: '' };
    const file = { path: 'a', content: 'b' };
    expect(stepOutput('write_file', file, ok, true)).toBeUndefined();
    expect(stepOutput('read_file', { offset: 9 }, ok, true)).toEqual({
      kind: 'text',
      of: 'file',
      text: '',
      offset: 9,
    });
    expect(
      stepOutput(
        'ask',
        {},
        { isError: true, text: 'The user canceled this question.' },
        true,
      ),
    ).toEqual({ kind: 'canceled', byUser: true });
  });

  it("shows a provider's own searches where the Web does", () => {
    const reply = {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Looking.' },
        { type: 'text', text: 'Found.' },
      ],
      nativeWebSearches: [
        {
          id: 's2',
          contentIndex: 9,
          name: 'web_fetch',
          args: { url: 'https://example.test' },
          sources: [],
          error: 'Refused',
        },
        {
          id: 's1',
          contentIndex: 1,
          name: 'web_search',
          args: { query: 'peas' },
          sources: [{ url: 'https://example.test/peas' }],
        },
      ],
    };
    const web = expandNativeWebSearches([reply as unknown as ChatMessage]);
    const [{ content }, ...results] = web as unknown as {
      content: { type: string; id?: string; text?: string }[];
      isError?: boolean;
    }[];
    const rows = storedItems([wire(reply)], [], null, {
      'work/m0/0:ended': true,
    }).flatMap((row): (Step | null)[] =>
      row.kind === 'steps' ? row.steps : row.kind === 'work' ? [] : [null],
    );
    expect(rows.map((row) => row?.key ?? 'text')).toEqual(
      content.map((part) => (part.id ? `call/${part.id}` : 'text')),
    );
    expect(
      rows.flatMap((row) =>
        row?.kind === 'tool' ? [[row.result?.text, row.result?.isError]] : [],
      ),
    ).toEqual(
      results.map((result) => [result.content[0].text, result.isError]),
    );
  });
});

describe('a picture the Agent looked at', () => {
  it.each<[string, JsonValue | undefined, string | undefined]>([
    ['read_file', { pictureId: 'p1' }, 'p1'],
    ['read_file', { pictureId: 4 }, undefined],
    ['read_file', ['p1'], undefined],
    ['read_file', null, undefined],
    ['read_file', undefined, undefined],
    ['run_command', { pictureId: 'p1' }, undefined],
  ])('%s %j', (name, details, expected) => {
    expect(toolPicture(name, details)).toBe(expected);
    expect(webToolPicture(name, details)).toBe(expected);
  });
});

describe('a long text', () => {
  it('keeps its start and end, cut at lines, and counts the rest', () => {
    const lines = Array.from({ length: 4000 }, (_, i) => `bed ${i} watered`);
    const text = lines.join('\n');
    const { start, hidden, end } = boundedText(text, 1000);
    expect(start.length + end.length).toBeLessThanOrEqual(1000);
    expect(start.length + hidden + end.length).toBe(text.length);
    expect(lines).toContain(start.split('\n').at(-1));
    expect(lines).toContain(end.split('\n')[0]);
    expect(end.endsWith('bed 3999 watered')).toBe(true);
  });

  it('never splits a character of a text without lines', () => {
    for (const text of ['🌱'.repeat(900), `a${'🌱'.repeat(900)}`]) {
      const { start, end } = boundedText(text, 1000);
      expect(() => encodeURIComponent(`${start}${end}`)).not.toThrow();
    }
    expect(boundedText('short')).toEqual({
      start: 'short',
      hidden: 0,
      end: '',
    });
  });

  it('leaves out the same part of one that grew, or none', () => {
    const text = 'bed watered\n'.repeat(200);
    const shown = boundedText(text, 1000);
    expect(grownText(`${text}more`, shown)).toEqual({
      ...shown,
      end: `${shown.end}more`,
    });
    const whole = boundedText(text, text.length);
    expect(grownText(`${text}more`, whole)).toEqual({
      start: `${text}more`,
      hidden: 0,
      end: '',
    });
  });

  it('cuts afresh a text that does not go on from what was shown', () => {
    const shown = boundedText('a'.repeat(30_000));
    for (const text of ['b'.repeat(30_000), `${'a'.repeat(8000)}final`])
      expect(grownText(text, shown)).toEqual(boundedText(text));
  });

  it('stands still at a bound while the user reads away from the end', () => {
    const thought = (length: number) =>
      'A bed in the shade. '.repeat(length / 20);
    // All of it shown, then a part left out, when the user left the end.
    for (const read of [7_000, 30_000]) {
      const left = boundedText(thought(read));
      const [some, more] = [30_000, 140_000].map((length) =>
        grownText(thought(read + length), left),
      );
      expect(some!.start.length + some!.end.length).toBeLessThanOrEqual(
        2 * MAX_STEP_TEXT,
      );
      expect(more).toEqual(some);
      expect(more!.start.startsWith(left.start)).toBe(true);
      expect(more!.hidden).toBe(left.hidden);
      expect(more!.end.startsWith(left.end)).toBe(true);
    }
  });

  it('keeps what is read of a command of which only the newest lines come', () => {
    const beds = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => `bed ${from + i}\n`).join('');
    const newest = (from: number, to: number) =>
      `… (earlier output omitted)\n${beds(from, to)}`;
    // The whole output still, then its newest lines, then newer ones.
    const once = keptText(newest(40, 140), beds(0, 100));
    expect(once).toBe(beds(0, 140));
    expect(keptText(newest(40, 140), once)).toBe(once);
    expect(keptText(newest(90, 190), newest(40, 140))).toBe(newest(40, 190));
    // Lines between that never came.
    expect(keptText(newest(300, 400), beds(0, 100))).toBe(
      `${beds(0, 100)}\n${newest(300, 400)}`,
    );
    // Lines that are all the same.
    const same = `… (earlier output omitted)\n${'wet\n'.repeat(50)}`;
    expect(keptText(same, same)).toBe(same);
    // Up to the bound; the whole text of an ended one.
    const full = 'x'.repeat(2 * MAX_STEP_TEXT);
    expect(keptText(newest(300, 400), full)).toBe(full);
    expect(keptText(beds(0, 400), newest(300, 400))).toBe(beds(0, 400));
  });
});
