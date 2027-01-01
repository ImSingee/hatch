import { expect, open, test } from 'nsh/test';
import type { AccessibilityNode, Platform } from 'nsh/test';
import { compileCard } from '@hatch/ui/card';
import cases from './cases.json';
import document from './document.json';
import markdown from './markdown.json';

type Entry = { role: string; name: string; checked?: boolean };
type Case = {
  id: string;
  markup: string;
  outline: { entries: Entry[]; texts: string[] };
};
type MarkdownCase = { source: string; blocks: unknown };

const handlers = {
  'hatch.theme.get': { ok: false, code: 'unavailable', message: 'none' },
  'hatch.nav.setTitle': { ok: true },
  'hatch.nav.setRoute': { ok: true },
};

/** Every look: iOS and Android natively, the web, macOS and Windows as the
 * shells name them. */
const LOOKS: [Platform, Record<string, unknown>][] = [
  ['ios', {}],
  ['android', {}],
  ['web', {}],
  ['web', { platform: 'macos' }],
  ['web', { platform: 'windows' }],
];

const ROLES: Record<string, string> = {
  header: 'heading',
  link: 'link',
  button: 'button',
  radio: 'radio',
  checkbox: 'checkbox',
  textbox: 'textbox',
  progressbar: 'progressbar',
  columnheader: 'columnheader',
  cell: 'cell',
};

/** The card's controls and landmarks, as the outline names them. */
function outlineOf(root: AccessibilityNode | null): Entry[] {
  const entries: Entry[] = [];
  const walk = (node: AccessibilityNode) => {
    // NSH reports a text input by its label alone, without a role; nothing
    // else in a card has a label and no role.
    const role = node.role
      ? ROLES[node.role]
      : node.label
        ? 'textbox'
        : undefined;
    if (role) {
      const entry: Entry = {
        role,
        name: node.name.replace(/\s+/g, ' ').trim(),
      };
      if (role === 'radio' || role === 'checkbox') {
        entry.checked = node.checked === 'true';
      }
      entries.push(entry);
    }
    for (const child of node.children) walk(child);
  };
  if (root) walk(root);
  return entries;
}

/** `main.tsx`'s Markdown that NSH's reader fails on. */
const UNREADABLE = '- > <!-- old 1. Update now';

const squeeze = (text: string) => text.replace(/\s+/g, '');

async function openCard(platform: Platform, params: Record<string, unknown>) {
  const app = await open('./main.tsx', {
    platform,
    host: { params, handlers },
  });
  await app.waitFor('text:Card');
  return app;
}

test('draws every example with the outline the platform gives it, on every look', async () => {
  for (const [platform, params] of LOOKS) {
    for (const entry of cases as Case[]) {
      const app = await openCard(platform, { ...params, example: entry.id });
      const where = `${entry.id} on ${params.platform ?? platform}`;
      // NSH's accessibility tree holds views, and a link inside a paragraph
      // is a span of its text: links are checked by pressing them below.
      expect([where, outlineOf(app.accessibility('id:card'))]).toEqual([
        where,
        entry.outline.entries.filter((item) => item.role !== 'link'),
      ]);
      for (const link of entry.outline.entries.filter(
        (item) => item.role === 'link',
      )) {
        await app.press(`text:${link.name}`);
        expect([
          where,
          app.texts().some((text) => text.startsWith('submitted: link ')),
        ]).toEqual([where, true]);
      }
      const shown = squeeze(app.texts().join(''));
      const missing = entry.outline.texts.filter(
        (text) => !shown.includes(squeeze(text)),
      );
      expect([where, missing]).toEqual([where, []]);
    }
  }
});

test('draws a card written in TSX as its markup', async () => {
  const tsx = await openCard('web', { example: 'tsx-deploy' });
  const markup = await openCard('web', { example: 'deploy' });
  expect(outlineOf(tsx.accessibility('id:card'))).toEqual(
    outlineOf(markup.accessibility('id:card')),
  );
  expect(tsx.texts()).toEqual(markup.texts());
});

test('sends the answers of the last row of buttons, with the other questions', async () => {
  const app = await openCard('web', { example: 'form' });
  await app.press('label:Dusk');
  await app.type('label:Note', 'after the rain');
  await app.press('label:Water now');
  await app.waitFor(
    'text:submitted: {"slot":"dusk","note":"after the rain","go":"now"}',
  );
  // Answered: read-only, the flag put away, no option's status to show.
  expect(app.shows('text:Urgent')).toBe(false);
  expect(app.enabled('label:Later')).toBe(false);
});

test('asks for a required answer before sending', async () => {
  const app = await openCard('web', { example: 'form' });
  await app.press('label:Water now');
  await app.waitFor('text:Choose an answer.');
  expect(app.shows('text:submitted: none')).toBe(true);
  await app.press('label:Dawn');
  await app.press('label:Water now');
  await app.waitFor('text:At dawn');
});

test('shows why the App refused the answers, and stays answerable', async () => {
  const app = await openCard('web', { example: 'form-failing' });
  await app.press('label:Dawn');
  await app.press('label:Water now');
  await app.waitFor('text:The valve did not answer.');
  expect(app.enabled('label:Later')).toBe(true);
});

test('takes answers again after a submit when repeatable', async () => {
  const app = await openCard('web', { example: 'form-repeatable' });
  await app.press('label:Dawn');
  await app.press('label:Later');
  await app.waitFor('text:submitted: {"slot":"dawn","go":"later"}');
  expect(app.enabled('label:Water now')).toBe(true);
});

test('sends no answer for an input the App took away', async () => {
  const app = await openCard('web', { example: 'form-removable' });
  await app.type('label:Extra', 'typed before it went');
  await app.press('label:Skip the note');
  await app.waitFor('text:No note needed');
  await app.press('label:Send');
  await app.waitFor('text:submitted: {}');
});

test('takes no other answer while a submit is pending', async () => {
  const app = await openCard('web', { example: 'form-pending' });
  await app.press('label:Option A');
  await app.press('label:Send');
  await app.waitUntil(() => !app.enabled('label:Option B'));
  expect(app.enabled('label:Option A')).toBe(false);
});

test('lays every block of a grid out in its columns', async () => {
  const app = await openCard('web', { example: 'layout' });
  const one = app.layout('text:Cell one')!;
  const two = app.layout('text:Cell two')!;
  const three = app.layout('text:Cell three')!;
  expect(two.x).toBeGreaterThan(one.x);
  expect(two.y).toBe(one.y);
  expect(three.x).toBe(one.x);
  expect(three.y).toBeGreaterThan(one.y);
});

test('opens the address a link button shows now', async () => {
  const app = await openCard('web', { example: 'layout' });
  await app.press('label:Next page');
  await app.press('label:Open page');
  await app.waitFor('text:submitted: link hatch://app/notes#/two');
});

test('keeps a row without buttons in one line on a phone', async () => {
  const app = await openCard('ios', { example: 'rows' });
  const left = app.layout('text:Left side')!;
  const right = app.layout('text:Right side')!;
  expect(right.x).toBeGreaterThan(left.x);
  expect(Math.abs(right.y - left.y)).toBeLessThan(left.height);
});

test('keeps each line of code on one line', async () => {
  const app = await openCard('ios', { example: 'rows' });
  const short = app.layout('text:short line')!;
  const long = app.layout(
    `text:${'a long log line that is wider than any phone '.repeat(3).trim()}`,
  )!;
  expect(long.height).toBe(short.height);
});

test('answers nothing on questions that replaced the submitted ones', async () => {
  const app = await openCard('web', { example: 'swap' });
  await app.type('label:First question', 'first answer');
  await app.press('label:Send');
  await app.waitFor('label:Second question');
  await app.wait(50);
  expect(app.enabled('label:Send')).toBe(true);
  expect(app.value('label:Second question')).toBe('');
});

test('starts a question that comes back without its old draft', async () => {
  const app = await openCard('web', { example: 'comeback' });
  await app.type('label:Note', 'old draft');
  await app.press('label:Toggle the note');
  await app.press('label:Toggle the note');
  await app.waitFor('label:Note');
  expect(app.value('label:Note')).toBe('');
  await app.press('label:Send');
  await app.waitFor('text:submitted: {}');
});

test('starts a question that comes back without the draft it started from', async () => {
  const app = await openCard('web', { example: 'comeback-draft' });
  await app.waitFor('label:Note');
  expect(app.value('label:Note')).toBe('old draft');
  await app.press('label:Toggle the note');
  await app.press('label:Toggle the note');
  await app.waitFor('label:Note');
  expect(app.value('label:Note')).toBe('');
  await app.press('label:Send');
  await app.waitFor('text:submitted: {}');
});

test('draws a reply form the App rewords with its new words', async () => {
  const app = await openCard('web', { example: 'reply-reworded' });
  await app.waitFor('label:Why');
  await app.press('label:Reword the form');
  await app.waitFor('label:Reason');
});

test('names the submit button a TSX card adds in the words it is given', async () => {
  const app = await openCard('web', { example: 'tsx-label' });
  await app.waitFor('label:发送');
});

test('names the submit button a markup card adds with the App label', async () => {
  const app = await openCard('web', { example: 'markup-label' });
  await app.waitFor('label:Save');
});

test('shows an answer given elsewhere read-only, with its status', async () => {
  const app = await openCard('web', {
    example: 'perm',
    answers: JSON.stringify({ decision: 'once' }),
  });
  await app.waitFor('text:已批准一次');
  expect(app.shows('text:等你批准')).toBe(false);
  expect(app.enabled('label:允许')).toBe(false);
});

test('reads Markdown as the platform does', () => {
  for (const entry of markdown as MarkdownCase[]) {
    const result = compileCard(
      `<Card><Markdown><![CDATA[${entry.source}]]></Markdown></Card>`,
    );
    expect([
      entry.source,
      result.ok ? result.content.children : result.issues,
    ]).toEqual([entry.source, entry.blocks]);
  }
});

test('shows the source of Markdown the reader fails on', async () => {
  const app = await openCard('ios', { example: 'unreadable' });
  const shown = app.texts();
  expect(shown).toContain('Written in TSX');
  expect(shown).toContain('Written as markup');
  expect(shown.filter((text) => text === UNREADABLE)).toHaveLength(2);
});

test('reports a tree nested too deeply as the platform does', () => {
  type Tree = { type: string; children?: (Tree | string)[] };
  let node: Tree = { type: 'Text', children: ['x'] };
  for (let level = 0; level < 20_000; level++) {
    node = { type: 'Column', children: [node] };
  }
  expect(compileCard({ type: 'Card', children: [node] })).toEqual({
    ok: false,
    issues: [
      {
        message: 'content is nested more than 8 levels deep',
        path: Array.from({ length: 9 }, () => 'children.0').join('.'),
      },
    ],
  });
});

test('draws each stored tree as the platform stores it, without compiling it, on every look', async () => {
  const stored = [
    ...(cases as Case[]).map((entry) => ({
      id: `stored-${entry.id}`,
      outline: entry.outline,
    })),
    { id: 'document', outline: document.outline as Case['outline'] },
  ];
  for (const [platform, params] of LOOKS) {
    for (const entry of stored) {
      const app = await openCard(platform, { ...params, example: entry.id });
      const where = `${entry.id} on ${params.platform ?? platform}`;
      expect([where, outlineOf(app.accessibility('id:card'))]).toEqual([
        where,
        entry.outline.entries.filter((item) => item.role !== 'link'),
      ]);
      for (const link of entry.outline.entries.filter(
        (item) => item.role === 'link',
      )) {
        await app.press(`text:${link.name}`);
        expect([
          where,
          app.texts().some((text) => text.startsWith('submitted: link ')),
        ]).toEqual([where, true]);
      }
      const shown = squeeze(app.texts().join(''));
      const missing = entry.outline.texts.filter(
        (text) => !shown.includes(squeeze(text)),
      );
      expect([where, missing]).toEqual([where, []]);
    }
  }
});

test('shows the children of a component a newer platform stored', async () => {
  const app = await openCard('web', { example: 'newer' });
  await app.waitFor('text:Inside a newer component');
  expect(app.shows('text:New')).toBe(true);
});

test('answers a stored card with its stored form, in the words it is given', async () => {
  const app = await openCard('web', { example: 'live-alert' });
  await app.press('label:确认');
  await app.waitFor('text:请选择一个答案。');
  await app.press('label:回滚到 v11, 约 1 分钟');
  await app.press('label:确认');
  await app.waitFor('text:submitted: {"plan":"rollback"}');
});

test("keeps the head it is given over an answer's status", async () => {
  const answered = await openCard('web', {
    example: 'stored-perm',
    answers: JSON.stringify({ decision: 'once' }),
  });
  await answered.waitFor('text:已批准一次');
  const edited = await openCard('web', {
    example: 'stored-perm',
    answers: JSON.stringify({ decision: 'once' }),
    head: 'Changed by the sender',
  });
  await edited.waitFor('text:Changed by the sender');
  expect(edited.shows('text:已批准一次')).toBe(false);
  expect(edited.enabled('label:允许')).toBe(false);
});

test('starts again from the draft it reported, when shown again', async () => {
  const app = await openCard('web', { example: 'reply' });
  await app.type('label:Why', 'still thinking');
  await app.waitFor('text:submitted: draft {"note":"still thinking"}');
  // The same form made again (a recycled row) with what it reported.
  const again = await openCard('web', {
    example: 'reply',
    draft: JSON.stringify({ note: 'still thinking' }),
  });
  expect(again.value('label:Why')).toBe('still thinking');
  await again.press('label:Approve');
  await again.waitFor(
    'text:submitted: {"note":"still thinking","go":"approve"}',
  );
});

test('asks a hand-written reply form with its own rules and words', async () => {
  const app = await openCard('web', { example: 'reply' });
  await app.press('label:Approve');
  await app.waitFor('text:请输入回答。');
  expect(app.shows('text:submitted: none')).toBe(true);
  await app.type('label:Why', 'looks good');
  await app.press('label:Approve');
  await app.waitFor('text:submitted: {"note":"looks good","go":"approve"}');
  expect(app.enabled('label:Deny')).toBe(false);
});
