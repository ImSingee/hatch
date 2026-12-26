/**
 * The messages of one open chat: what the UI says of all of them, and the
 * rows of those near the screen. NSH's list keeps no others in the page, so
 * a message is named by its key, never by an element.
 */
import type { ChatText } from '../../../../packages/hatch-platform-ui/app/host/contract';

export type Rows = ReturnType<typeof createRows>;

/** The list keeps rows a little beyond the screen, and those it will use
 * again far away from it, in pixels. */
const NEAR = 1000;

export function createRows() {
  let mark = '';
  let order: readonly string[] = [];
  let index = new Map<string, number>();
  let texts: ChatText['texts'] = {};
  let live: ChatText['live'] = {};
  let version = 0;

  return {
    set(name: string, value: unknown) {
      version += 1;
      if (name === 'rows') mark = `${value as string}/`;
      if (name === 'texts') texts = (value as ChatText['texts']) ?? {};
      if (name === 'live') live = (value as ChatText['live']) ?? {};
      if (name === 'keys') {
        order = (value as ChatText['keys']) ?? [];
        index = new Map(order.map((key, at) => [key, at]));
      }
    },
    /** Changes with every `set`. */
    version: () => version,
    order: () => order,
    indexOf: (key: string) => index.get(key),
    textOf: (key: string) => live[key] ?? texts[key] ?? '',
    /** Whether the message still changes: its row is ahead of its text. */
    grows: (key: string) => key in live,
    /** The rows in the page, by key. */
    shown(): Map<string, HTMLElement> {
      const rows = new Map<string, HTMLElement>();
      if (mark === '' || !order.length) return rows;
      for (const row of document.querySelectorAll<HTMLElement>(
        `[data-testid^="${CSS.escape(mark)}"]`,
      )) {
        const key = row.dataset.testid?.slice(mark.length) ?? '';
        if (!index.has(key)) continue;
        // A hidden section keeps its rows, and so does what a dialog covers.
        if (!row.checkVisibility({ visibilityProperty: true })) continue;
        if (row.closest('[inert]')) continue;
        const { top, bottom, height } = row.getBoundingClientRect();
        if (height > 0 && bottom > -NEAR && top < innerHeight + NEAR)
          rows.set(key, row);
      }
      return rows;
    },
  };
}

/** The scrolling list a row is in. */
export const listOf = (row: HTMLElement): HTMLElement =>
  row.closest<HTMLElement>('[role="list"]') ?? document.body;

export function textNodes(row: HTMLElement): Text[] {
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  return nodes;
}

const solid = (text: string) => text.replaceAll(/\s/g, '');

/**
 * A row's text before and after an offset, which counts over its text nodes.
 * It is cut from what the UI says of the row, whose lines and blank lines
 * are a copy's; the two are one text but for the white space. Where they are
 * not (a text that grows), the row's own is taken as it lies in the page.
 */
export function splitText(
  row: HTMLElement,
  offset: number,
  text: string,
): { before: string; after: string } {
  const nodes = textNodes(row);
  const whole = nodes.map((node) => node.data).join('');
  if (solid(whole) !== solid(text)) {
    let at = 0;
    const from = { before: '', after: '' };
    let last: DOMRect | null = null;
    let ended = false;
    for (const node of nodes) {
      const cut = Math.min(Math.max(offset - at, 0), node.length);
      at += node.length;
      // A button's name is in no copy, unless the UI says it, as a step's.
      const { userSelect, webkitUserSelect } = getComputedStyle(
        node.parentElement!,
      );
      if (
        (userSelect || webkitUserSelect) === 'none' &&
        !solid(text).includes(solid(node.data))
      )
        continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getClientRects()[0];
      // What takes no room stands for a line's end already.
      const mark =
        box && last && !ended && Math.abs(box.top - last.top) > 4 ? '\n' : '';
      last = box ?? null;
      ended = node.data.endsWith('\n');
      if (cut > 0) from.before += mark + node.data.slice(0, cut);
      if (cut < node.length)
        from.after += (cut ? '' : mark) + node.data.slice(cut);
    }
    return from;
  }
  let left = solid(whole.slice(0, offset)).length;
  let at = 0;
  for (; left > 0; at += 1) if (!/\s/.test(text[at]!)) left -= 1;
  // The white space before the offset, as of an indented line. The lines'
  // ends are not in the row.
  for (const space of /\s*$/.exec(whole.slice(0, offset))![0]) {
    while (space !== '\n' && text[at] === '\n') at += 1;
    if (text[at] !== space) break;
    at += 1;
  }
  return { before: text.slice(0, at), after: text.slice(at) };
}

/** All a row says: what is in the page where that is more, as with a step
 * the user opened. Nothing where the UI gives nothing. */
export const shownText = (row: HTMLElement | undefined, text: string) =>
  row && text !== '' && solid(row.textContent ?? '').length > solid(text).length
    ? splitText(row, 0, text).after
    : text;

export function rangeBetween(
  row: HTMLElement,
  from: number,
  to: number,
): Range | null {
  const range = document.createRange();
  let at = 0;
  let last: Text | null = null;
  for (const node of textNodes(row)) {
    if (!last && from <= at + node.length) range.setStart(node, from - at);
    else if (!last) {
      at += node.length;
      continue;
    }
    last = node;
    if (to <= at + node.length) {
      range.setEnd(node, Math.max(0, to - at));
      return range;
    }
    at += node.length;
  }
  if (last) range.setEnd(last, last.length);
  return last ? range : null;
}
