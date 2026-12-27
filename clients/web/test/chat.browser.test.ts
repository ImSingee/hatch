/**
 * Finding and selecting in a chat of which the page holds a few rows, as
 * NSH's list keeps them: a stand-in list draws the rows the test names.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createChatText } from '../src/chat/text';
import type { NativeComponentView } from '../src/player';

const KEYS = Array.from({ length: 30 }, (_, at) => `m${at}`);
const TEXTS = Object.fromEntries(KEYS.map((key) => [key, `text of ${key}`]));

let list: HTMLElement;
let field: HTMLTextAreaElement;
let view: NativeComponentView;
let revealed: string[];

const frame = () =>
  new Promise<void>((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => done())),
  );

/** The list with the rows `first` to `last` in the page. */
async function draw(first: number, last: number) {
  list.replaceChildren(
    ...KEYS.slice(first, last + 1).map((key) => {
      const row = document.createElement('div');
      row.dataset.testid = `chat-1/${key}`;
      row.style.height = '40px';
      row.append(
        Object.assign(document.createElement('span'), {
          textContent: TEXTS[key],
        }),
      );
      return row;
    }),
  );
  await frame();
}

const copies = (place: string) =>
  [...document.querySelectorAll(`[data-chat-text="${place}"] > *`)].map(
    (copy) => copy.textContent,
  );
const rowOf = (key: string) =>
  list.querySelector<HTMLElement>(`[data-testid="chat-1/${key}"] span`)!;

/** A mouse at the start (or the end) of a row's text. */
function mouse(
  type: string,
  key: string,
  side: 'start' | 'end' = 'start',
  more: PointerEventInit = {},
) {
  const box = rowOf(key).getBoundingClientRect();
  const x = side === 'start' ? box.left + 1 : box.right - 1;
  const y = (box.top + box.bottom) / 2;
  document.elementFromPoint(x, y)?.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerType: 'mouse',
      clientX: x,
      clientY: y,
      ...more,
    }),
  );
}

/** What Copy puts on the clipboard; `null` where the browser's stands. */
function copied(): string | null {
  const event = new ClipboardEvent('copy', {
    clipboardData: new DataTransfer(),
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(event);
  return event.defaultPrevented
    ? event.clipboardData!.getData('text/plain')
    : null;
}

/** Whether the browser's own selection is not drawn. */
const hidden = () =>
  document.documentElement.classList.contains('hatch-chat-selection');

function selectAll() {
  const event = new KeyboardEvent('keydown', {
    key: 'a',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event.defaultPrevented;
}

function start() {
  view = createChatText({
    emit: (_name, key) => void revealed.push(key as string),
  });
  view.setProp('rows', 'chat-1');
  view.setProp('keys', KEYS);
  view.setProp('texts', TEXTS);
}

beforeEach(async () => {
  revealed = [];
  list = document.createElement('div');
  list.setAttribute('role', 'list');
  Object.assign(list.style, { height: '400px', overflow: 'auto' });
  field = document.createElement('textarea');
  document.body.append(list, field);
  start();
  await draw(10, 14);
});

afterEach(() => {
  view.destroy?.();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test('the browser finds the messages without a row, in the order of the chat', async () => {
  expect(copies('above')).toEqual(KEYS.slice(0, 10).map((key) => TEXTS[key]));
  expect(copies('below')).toEqual(KEYS.slice(15).map((key) => TEXTS[key]));
  expect(document.body.firstElementChild).toBe(
    document.querySelector('[data-chat-text="above"]'),
  );
  await draw(3, 5);
  expect(copies('above')).toHaveLength(3);
  expect(copies('below')).toHaveLength(24);
  // What an answer adds as it comes.
  view.setProp('live', { m29: 'text of m29 and more' });
  await frame();
  expect(copies('below').at(-1)).toBe('text of m29 and more');

  // Another screen covers the chat: its text is not to be met there.
  list.style.visibility = 'hidden';
  await vi.waitFor(() =>
    expect([...copies('above'), ...copies('below')]).toEqual([]),
  );
  list.style.visibility = '';
  await vi.waitFor(() => expect(copies('above')).toHaveLength(3));

  view.destroy?.();
  expect(document.querySelector('[data-chat-text]')).toBeNull();
});

test('a match in such a message has the chat show it', async () => {
  const copy = [
    ...document.querySelectorAll('[data-chat-text="above"] > *'),
  ][2]!;
  copy.dispatchEvent(new Event('beforematch', { bubbles: true }));
  await vi.waitFor(() => expect(revealed.length).toBeGreaterThan(1));
  expect(new Set(revealed)).toEqual(new Set(['m2']));
  await draw(2, 6);
  // The next find goes on from the message.
  await vi.waitFor(() =>
    expect(rowOf('m2').contains(getSelection()!.anchorNode)).toBe(true),
  );
  const asked = revealed.length;
  await new Promise((done) => setTimeout(done, 300));
  expect(revealed).toHaveLength(asked);
});

test('a drag keeps its start when that row leaves the page', async () => {
  mouse('pointerdown', 'm13');
  await draw(4, 8);
  mouse('pointermove', 'm5', 'end');
  await frame();
  expect(CSS.highlights.get('hatch-chat')!.size).toBe(4);
  mouse('pointerup', 'm5', 'end');
  const text = copied()!;
  // Both ends lie at the edge of their message.
  expect(text.split('\n\n')).toEqual(
    KEYS.slice(6, 13).map((key) => TEXTS[key]),
  );
  // The pointer has moved on without its button: the selection stands.
  mouse('pointermove', 'm8');
  await frame();
  expect(copied()).toBe(text);

  // Shift and a click move the end; a click elsewhere ends it.
  mouse('pointerdown', 'm8', 'start', { shiftKey: true });
  expect(copied()!.split('\n\n')).toEqual(
    KEYS.slice(8, 13).map((key) => TEXTS[key]),
  );
  mouse('pointerdown', 'm8');
  mouse('pointerup', 'm8');
  await frame();
  expect(copied()).toBeNull();
  expect(CSS.highlights.get('hatch-chat')!.size).toBe(0);
});

test('an end is cut from the message’s own text, its lines with it', async () => {
  const lines = ['Steps', '1.', 'Read the lease', 'let a = 1;', 'b();'];
  const said = 'Steps\n\n1. Read the lease\n\nlet a = 1;\nb();';
  const lay = (key: string) =>
    rowOf(key).parentElement!.replaceChildren(
      ...lines.map((text) => {
        const line = document.createElement('div');
        line.append(
          Object.assign(document.createElement('span'), { textContent: text }),
        );
        return line;
      }),
    );
  view.setProp('texts', { ...TEXTS, m11: said });
  lay('m11');
  await frame();
  mouse('pointerdown', 'm11');
  mouse('pointermove', 'm12', 'end');
  mouse('pointerup', 'm12', 'end');
  expect(copied()).toBe(`${said}\n\n${TEXTS.m12}`);
  // The row is ahead of what was said of it, as while it grows.
  view.setProp('texts', { ...TEXTS, m11: 'Steps' });
  await frame();
  mouse('pointerdown', 'm11');
  mouse('pointermove', 'm12', 'end');
  mouse('pointerup', 'm12', 'end');
  expect(copied()).toBe(`${lines.join('\n')}\n\n${TEXTS.m12}`);
});

test('within one message, and with a finger, the browser selects', async () => {
  mouse('pointerdown', 'm11');
  mouse('pointermove', 'm11', 'end');
  mouse('pointerup', 'm11', 'end');
  expect(copied()).toBeNull();
  mouse('pointerdown', 'm11', 'start', { pointerType: 'touch' });
  mouse('pointermove', 'm13', 'end', { pointerType: 'touch' });
  mouse('pointerup', 'm13', 'end', { pointerType: 'touch' });
  expect(copied()).toBeNull();
});

test('select all takes the chat after a press in it, and a field its own', async () => {
  expect(selectAll()).toBe(false);
  mouse('pointerdown', 'm12');
  mouse('pointerup', 'm12');
  expect(selectAll()).toBe(true);
  expect(copied()).toBe(KEYS.map((key) => TEXTS[key]).join('\n\n'));
  field.focus();
  expect(copied()).toBeNull();
  expect(selectAll()).toBe(false);
});

test('a copy keeps the white space of what is selected', async () => {
  const code = '    if (a)\n      b();';
  view.setProp('texts', { ...TEXTS, m11: code, m12: '\n' });
  const [first, blank] = [rowOf('m11'), rowOf('m12')];
  for (const [span, text] of [
    [first, code],
    [blank, '\n'],
  ] as const) {
    span.textContent = text;
    span.style.whiteSpace = 'pre';
  }
  await frame();
  mouse('pointerdown', 'm13', 'end');
  mouse('pointermove', 'm11');
  mouse('pointerup', 'm11');
  // A message without text leaves no gap.
  expect(copied()).toBe(`${code}\n\n${TEXTS.m13}`);
});

test('a selection the keyboard changes is the browser’s again', async () => {
  const drag = async () => {
    mouse('pointerdown', 'm11');
    getSelection()!.setBaseAndExtent(
      rowOf('m11').firstChild!,
      0,
      rowOf('m13').firstChild!,
      4,
    );
    mouse('pointermove', 'm13', 'end');
    mouse('pointerup', 'm13', 'end');
    await frame();
    expect(copied()).not.toBeNull();
  };
  const press = async (key: string, more: KeyboardEventInit = {}) => {
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, ...more }),
    );
    await frame();
  };
  await drag();
  // The keys of a copy, and a move that changes nothing.
  await press('Control', { ctrlKey: true });
  await press('c', { ctrlKey: true });
  await press('ArrowUp');
  expect(copied()).not.toBeNull();

  getSelection()!.removeAllRanges();
  await press('ArrowRight', { shiftKey: true });
  // What was painted is the browser's to change.
  expect(copied()).toBeNull();
  expect(hidden()).toBe(false);
  expect(getSelection()!.toString()).toContain(TEXTS.m12);
  expect(rowOf('m13').contains(getSelection()!.focusNode)).toBe(true);

  await drag();
  await press('ArrowRight');
  getSelection()!.collapseToEnd();
  await vi.waitFor(() => expect(copied()).toBeNull());
  expect(CSS.highlights.get('hatch-chat')!.size).toBe(0);
});

/** The find bar takes the focus, and leaves the match selected. */
async function find(key: string) {
  window.dispatchEvent(new Event('blur'));
  getSelection()!.removeAllRanges();
  const page = window as unknown as { find(text: string): boolean };
  expect(page.find(TEXTS[key]!)).toBe(true);
  expect(String(getSelection())).toBe(TEXTS[key]);
  await frame();
}

test('Shift and a press go on from the last match', async () => {
  const goOn = (to: string) => {
    mouse('pointerdown', to, 'end', { shiftKey: true });
    mouse('pointerup', to, 'end', { shiftKey: true });
    return copied()?.split('\n\n');
  };
  const texts = (first: number, last: number) =>
    KEYS.slice(first, last + 1).map((key) => TEXTS[key]);
  // After a click, with nothing selected.
  mouse('pointerdown', 'm10');
  mouse('pointerup', 'm10');
  await find('m13');
  expect(goOn('m14')).toEqual(texts(13, 14));

  // The second match after select all.
  mouse('pointerdown', 'm10');
  mouse('pointerup', 'm10');
  expect(selectAll()).toBe(true);
  await find('m11');
  await find('m12');
  expect(goOn('m14')).toEqual(texts(12, 14));

  // The match had no row.
  mouse('pointerdown', 'm14');
  mouse('pointerup', 'm14');
  document
    .querySelector('[data-chat-text="above"] > *')!
    .dispatchEvent(new Event('beforematch', { bubbles: true }));
  await vi.waitFor(() => expect(revealed).toContain('m0'));
  await draw(0, 4);
  await frame();
  expect(goOn('m4')).toEqual(texts(0, 4));
});

test('a match outside the chat ends its selection', async () => {
  const aside = document.createElement('p');
  aside.textContent = 'a section of the app';
  document.body.append(aside);
  mouse('pointerdown', 'm12');
  mouse('pointerup', 'm12');
  expect(selectAll()).toBe(true);
  await frame();
  expect(hidden()).toBe(true);
  const [text] = aside.childNodes;
  getSelection()!.setBaseAndExtent(text!, 2, text!, 9);
  await vi.waitFor(() => expect(hidden()).toBe(false));
  // The match is what Copy takes, and Shift and a press are the browser's.
  expect(copied()).toBeNull();
  mouse('pointerdown', 'm14', 'end', { shiftKey: true });
  mouse('pointerup', 'm14', 'end', { shiftKey: true });
  expect(copied()).toBeNull();
});

test('what the browser finds is the selection then', async () => {
  const all = KEYS.map((key) => TEXTS[key]).join('\n\n');
  const select = (key: string) => {
    mouse('pointerdown', key);
    mouse('pointerup', key);
    expect(selectAll()).toBe(true);
    expect(copied()).toBe(all);
  };
  // In a message without a row.
  select('m12');
  document
    .querySelector('[data-chat-text="below"] > *')!
    .dispatchEvent(new Event('beforematch', { bubbles: true }));
  await frame();
  expect(copied()).toBeNull();
  expect(hidden()).toBe(false);

  // In one with a row.
  mouse('pointerdown', 'm11');
  mouse('pointermove', 'm12', 'end');
  mouse('pointerup', 'm12', 'end');
  expect(copied()).not.toBeNull();
  await find('m13');
  expect(copied()).toBeNull();
  expect(hidden()).toBe(false);
  // It goes on from there.
  mouse('pointerdown', 'm14', 'end', { shiftKey: true });
  mouse('pointerup', 'm14', 'end', { shiftKey: true });
  expect(copied()).toBe(`${TEXTS.m13}\n\n${TEXTS.m14}`);

  // The menu's own selection of a painted part is not a match.
  await draw(13, 13);
  select('m13');
  await frame();
  rowOf('m13').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
  await frame();
  expect(copied()).toBe(all);
});

test('a press the UI takes, as on its scroll bar, leaves the selection', async () => {
  mouse('pointerdown', 'm11');
  mouse('pointermove', 'm12', 'end');
  mouse('pointerup', 'm12', 'end');
  const text = copied();
  expect(text).not.toBeNull();
  const take = (event: Event) => event.preventDefault();
  list.addEventListener('pointerdown', take);
  mouse('pointerdown', 'm13');
  mouse('pointermove', 'm14', 'end');
  mouse('pointerup', 'm14', 'end');
  await frame();
  expect(copied()).toBe(text);
  // The selection's other end can still be set.
  list.removeEventListener('pointerdown', take);
  mouse('pointerdown', 'm14', 'end', { shiftKey: true });
  expect(copied()).toContain(TEXTS.m14);
});

test('a press counts though the UI draws the message anew for it', async () => {
  // As a reply that streams does.
  list.addEventListener(
    'pointerdown',
    ({ target }) => {
      const pressed = target as HTMLElement;
      pressed.replaceWith(pressed.cloneNode(true));
    },
    { once: true },
  );
  mouse('pointerdown', 'm11');
  mouse('pointermove', 'm12', 'end');
  mouse('pointerup', 'm12', 'end');
  await frame();
  expect(copied()).toBe(`${TEXTS.m11}\n\n${TEXTS.m12}`);
});

test('a menu over a field leaves its caret, one over the chat offers Copy', async () => {
  mouse('pointerdown', 'm11');
  mouse('pointermove', 'm13', 'end');
  mouse('pointerup', 'm13', 'end');
  await frame();
  getSelection()!.removeAllRanges();
  field.value = 'typed';
  field.focus();
  const menu = (on: Element) =>
    on.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
  menu(field);
  expect(getSelection()!.toString()).not.toContain(TEXTS.m12);
  document.execCommand('insertText', false, ' more');
  expect(field.value).toContain(' more');
  field.blur();
  menu(rowOf('m12'));
  expect(getSelection()!.toString()).toContain(TEXTS.m12);
});

test('select all stands when a saved answer’s row gets another key', async () => {
  mouse('pointerdown', 'm12');
  mouse('pointerup', 'm12');
  expect(selectAll()).toBe(true);
  view.setProp('keys', [...KEYS.slice(0, -1), 'saved']);
  view.setProp('texts', { ...TEXTS, saved: 'the saved answer' });
  await frame();
  expect(copied()).toBe(
    [...KEYS.slice(0, -1).map((key) => TEXTS[key]), 'the saved answer'].join(
      '\n\n',
    ),
  );
});

test('Shift and a press shorten select all, whose first message is far away', async () => {
  mouse('pointerdown', 'm12');
  mouse('pointerup', 'm12');
  expect(selectAll()).toBe(true);
  // It is read again before the press.
  view.setProp('texts', { ...TEXTS, m0: 'text of m0 anew' });
  await frame();
  mouse('pointerdown', 'm12', 'end', { shiftKey: true });
  mouse('pointerup', 'm12', 'end', { shiftKey: true });
  await frame();
  expect(copied()).toBe(
    ['text of m0 anew', ...KEYS.slice(1, 13).map((key) => TEXTS[key])].join(
      '\n\n',
    ),
  );
});

test('Shift and a press can be dragged on', async () => {
  mouse('pointerdown', 'm11');
  mouse('pointerup', 'm11');
  mouse('pointerdown', 'm12', 'end', { shiftKey: true });
  mouse('pointermove', 'm14', 'end', { shiftKey: true });
  mouse('pointerup', 'm14', 'end', { shiftKey: true });
  mouse('pointermove', 'm10');
  expect(copied()!.split('\n\n')).toEqual(
    KEYS.slice(11, 15).map((key) => TEXTS[key]),
  );
});

test('Shift and a press in the message a selection starts in go on from that start', async () => {
  const half = async (key: string) => {
    const { width, height } = rowOf(key).getBoundingClientRect();
    await userEvent.click(rowOf(key), {
      modifiers: ['Shift'],
      position: { x: width / 2, y: height / 2 },
    });
    await frame();
    expect(copied()).toBeNull();
    return String(getSelection());
  };
  // Of select all, which the browser's own selection knows nothing of.
  mouse('pointerdown', 'm12');
  mouse('pointerup', 'm12');
  getSelection()!.collapse(rowOf('m12').firstChild!, 3);
  expect(selectAll()).toBe(true);
  await draw(0, 4);
  const start = await half('m0');
  expect(start).not.toBe('');
  expect(TEXTS.m0!.startsWith(start)).toBe(true);

  // Of a press whose row left the page and came back.
  await draw(10, 14);
  mouse('pointerdown', 'm13', 'end');
  mouse('pointerup', 'm13', 'end');
  await draw(4, 8);
  await draw(10, 14);
  const end = await half('m13');
  expect(end).not.toBe('');
  expect(TEXTS.m13!.includes(end)).toBe(true);
});

test('a copy has what the rows show, also what came after the press', async () => {
  mouse('pointerdown', 'm11');
  mouse('pointerup', 'm11');
  rowOf('m11').textContent = 'text of m11 and more';
  view.setProp('live', { m11: 'text of m11 and more' });
  // A step the user opened: the UI says its line alone.
  // Its line is a button's; so is what the UI does not say.
  rowOf('m12').style.userSelect = 'none';
  rowOf('m12').parentElement!.insertAdjacentHTML(
    'beforeend',
    '<div style="white-space:pre"><span>its output\n</span><span>and more</span></div><div style="user-select:none">Copy</div>',
  );
  // Of this one nothing is to leave the UI.
  view.setProp('texts', { ...TEXTS, m13: '' });
  await frame();
  mouse('pointerdown', 'm14', 'end', { shiftKey: true });
  expect(copied()).toBe(
    `text of m11 and more\n\n${TEXTS.m12}\nits output\nand more\n\n${TEXTS.m14}`,
  );
});

test('a reply being written is copied as the UI says it, a little behind', async () => {
  mouse('pointerdown', 'm12');
  rowOf('m14').innerHTML = '<b>a</b> <b>b</b> and more words by now';
  view.setProp('live', { m14: 'a\tb and' });
  expect(selectAll()).toBe(true);
  expect(copied()).toContain('a\tb and\n\n');
});

test('what lies under a dialog is neither found nor copied', async () => {
  mouse('pointerdown', 'm12');
  expect(selectAll()).toBe(true);
  list.inert = true;
  await vi.waitFor(() =>
    expect([...copies('above'), ...copies('below')]).toEqual([]),
  );
  expect(copied()).toBeNull();
  list.inert = false;
  await vi.waitFor(() => expect(copies('above')).toHaveLength(10));
  expect(copied()).not.toBeNull();
});

test('a finger or a pen takes over from a selection', async () => {
  mouse('pointerdown', 'm11');
  expect(selectAll()).toBe(true);
  await frame();
  expect(hidden()).toBe(true);
  mouse('pointerdown', 'm12', 'start', { pointerType: 'touch' });
  expect(copied()).toBeNull();
  await frame();
  expect(hidden()).toBe(false);
  expect(CSS.highlights.get('hatch-chat')!.size).toBe(0);
});

test('the browser’s own selections are seen while the chat is not', async () => {
  mouse('pointerdown', 'm11');
  expect(selectAll()).toBe(true);
  await frame();
  expect(hidden()).toBe(true);
  list.style.visibility = 'hidden';
  await vi.waitFor(() => expect(hidden()).toBe(false));
  list.style.visibility = '';
  await vi.waitFor(() => expect(hidden()).toBe(true));
  field.focus();
  await vi.waitFor(() => expect(hidden()).toBe(false));
  field.blur();
  await vi.waitFor(() => expect(hidden()).toBe(true));
  view.destroy?.();
  expect(hidden()).toBe(false);
});

test('a row laid out anew keeps its ground, without a frame between', async () => {
  mouse('pointerdown', 'm11');
  expect(selectAll()).toBe(true);
  await frame();
  const painted = () => [...CSS.highlights.get('hatch-chat')!].map(String);
  expect(painted()).toContain(TEXTS.m12);
  // As the UI does for each word an answer grows by.
  rowOf('m12').replaceWith(
    Object.assign(document.createElement('span'), {
      textContent: 'text of m12 and more',
    }),
  );
  // Observers have run by then, and no frame has been drawn.
  await Promise.resolve();
  expect(painted()).toContain('text of m12 and more');
  expect(painted()).toHaveLength(5);
});

test('a press on something over the messages starts no selection', async () => {
  const menu = document.createElement('div');
  menu.textContent = 'A menu';
  const box = list.getBoundingClientRect();
  Object.assign(menu.style, {
    position: 'fixed',
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: '300px',
    height: '100px',
  });
  document.body.append(menu);
  mouse('pointerdown', 'm10');
  menu.remove();
  mouse('pointermove', 'm13');
  mouse('pointerup', 'm13');
  expect(copied()).toBeNull();
});

test('an older browser keeps its own ways', async () => {
  view.destroy?.();
  vi.stubGlobal('Highlight', undefined);
  start();
  await draw(10, 14);
  mouse('pointerdown', 'm11');
  mouse('pointermove', 'm13', 'end');
  mouse('pointerup', 'm13', 'end');
  expect(copied()).toBeNull();
  expect(copies('above')).toHaveLength(10);
});

test.each([
  ['a word', 'dblClick', ['of m11', 'text of']],
  ['a paragraph', 'tripleClick', ['text of m11', 'text of m11']],
] as const)(
  'a selection that starts with %s keeps all of it, whichever way it goes on',
  async (_name, click, [below, above]) => {
    // In the middle of "of".
    const word = document.createRange();
    word.setStart(rowOf('m11').firstChild!, 5);
    word.setEnd(rowOf('m11').firstChild!, 7);
    const box = word.getBoundingClientRect();
    const row = rowOf('m11').getBoundingClientRect();
    await userEvent[click](rowOf('m11'), {
      position: {
        x: (box.left + box.right) / 2 - row.left,
        y: row.height / 2,
      },
    });
    await frame();
    mouse('pointerdown', 'm12', 'end', { shiftKey: true });
    mouse('pointerup', 'm12', 'end');
    expect(copied()!.split('\n\n')).toEqual([below, 'text of m12']);
    mouse('pointerdown', 'm10', 'start', { shiftKey: true });
    mouse('pointerup', 'm10', 'start');
    expect(copied()!.split('\n\n')).toEqual(['text of m10', above]);
  },
);
