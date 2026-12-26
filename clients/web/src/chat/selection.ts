/**
 * A selection over several messages of a chat. The browser's own loses an
 * end when that message's row leaves the page, so this one keeps both as a
 * message and an offset, paints the part that is in the page and gives
 * `copy` the messages' text. Within one message the browser's own stands.
 * With a mouse only: on a touch screen the handles are the browser's.
 */
import { listOf, rangeBetween, splitText, textNodes } from './rows';
import type { Rows } from './rows';

export type Selecting = {
  paint(shown: Map<string, HTMLElement>): void;
  end(): void;
};

/** `before` and `after` are the message's text on either side: its row may
 * be gone when they are wanted. */
type End = { key: string; offset: number; before: string; after: string };

const NAME = 'hatch-chat';
const ON = 'hatch-chat-selection';

const MOVES = /^(?:Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/;

/** Without the empty lines around it; a line keeps its white space. */
const lines = (text: string) =>
  text.replace(/^(?:[^\S\n]*\n)+/, '').replace(/(?:\n[^\S\n]*)+$/, '');

const inField = () =>
  document.activeElement?.matches('input, textarea, [contenteditable]') ??
  false;

function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  if (document.caretPositionFromPoint) {
    const at = document.caretPositionFromPoint(x, y);
    return at && { node: at.offsetNode, offset: at.offset };
  }
  const at = document.caretRangeFromPoint(x, y);
  return at && { node: at.startContainer, offset: at.startOffset };
}

/** The end nearest a point: in the row at its height, else the first or last
 * one, as the browser's own selection takes it. */
function endAt(
  rows: Rows,
  shown: Map<string, HTMLElement>,
  x: number,
  y: number,
): End | null {
  let best: { key: string; row: HTMLElement } | null = null;
  let far = Infinity;
  for (const [key, row] of shown) {
    const box = row.getBoundingClientRect();
    const off = Math.max(box.top - y, y - box.bottom, 0);
    if (off < far) [far, best] = [off, { key, row }];
  }
  if (!best) return null;
  const { key, row } = best;
  far = Infinity;
  let at = 0;
  let offset = 0;
  const range = document.createRange();
  for (const node of textNodes(row)) {
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) {
      const down = Math.max(box.top - y, y - box.bottom, 0);
      const aside = Math.max(box.left - x, x - box.right, 0);
      // The line counts first, then the place in it.
      if (down * 1000 + aside >= far) continue;
      far = down * 1000 + aside;
      const caret = caretAt(
        Math.min(Math.max(x, box.left + 1), box.right - 1),
        (box.top + box.bottom) / 2,
      );
      offset =
        at +
        (caret?.node === node
          ? caret.offset
          : y > box.bottom || x > box.right
            ? node.length
            : 0);
    }
    at += node.length;
  }
  return { key, offset, ...splitText(row, offset, rows.textOf(key)) };
}

export function createSelecting(
  rows: Rows,
  /** The page changed: `paint` is due. */
  changed: () => void,
): Selecting | null {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return null;

  let highlight = CSS.highlights.get(NAME);
  if (!highlight) {
    highlight = new Highlight();
    CSS.highlights.set(NAME, highlight);
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      `::highlight(${NAME}){background-color:Highlight;color:HighlightText}` +
        // The browser's own goes on under it, and keeps scrolling the list
        // while the pointer is held at its edge.
        `.${ON} ::selection{background-color:transparent!important}`,
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }
  const painted = highlight;
  const mine = new Set<Range>();

  let anchor: End | null = null;
  let focus: End | null = null;
  /** All of the chat, also one of a single message. */
  let all = false;
  /** The pointer, while its button is down. */
  let held: { x: number; y: number } | null = null;
  /** The last key was one that moves a caret. */
  let moved = false;
  /** The browser's own selection is not drawn. */
  let hiding = false;

  /** The ends in reading order, once they lie in two messages. */
  function span() {
    if (!anchor || !focus) return null;
    const a = rows.indexOf(anchor.key);
    const b = rows.indexOf(focus.key);
    if (a === undefined || b === undefined || (a === b && !all)) return null;
    return a <= b
      ? { from: anchor, to: focus, first: a, last: b }
      : { from: focus, to: anchor, first: b, last: a };
  }

  function text(): string | null {
    const now = span();
    if (!now) return null;
    const between = (from: number, to: number) =>
      rows.order().slice(from, to).map(rows.textOf);
    return (
      all
        ? between(0, now.last + 1)
        : [now.from.after, ...between(now.first + 1, now.last), now.to.before]
    )
      .map(lines)
      .filter((part) => part.trim())
      .join('\n\n');
  }

  const clear = () => {
    for (const range of mine) painted.delete(range);
    mine.clear();
  };
  const hide = (value: boolean) => {
    if (hiding !== value) document.documentElement.classList.toggle(ON, value);
    hiding = value;
  };

  /** Has the browser's own select what is painted. */
  function handOver() {
    const now = span();
    const ranges = [...mine].sort((a, b) =>
      a.compareBoundaryPoints(Range.START_TO_START, b),
    );
    const first = ranges[0];
    const last = ranges.at(-1);
    if (!now || !first || !last) return false;
    const from = [first.startContainer, first.startOffset] as const;
    const to = [last.endContainer, last.endOffset] as const;
    getSelection()?.setBaseAndExtent(
      ...(now.from === anchor
        ? ([...from, ...to] as const)
        : ([...to, ...from] as const)),
    );
    return true;
  }

  function leave() {
    focus = null;
    all = false;
    changed();
  }

  const listeners = new AbortController();
  const on = <K extends keyof WindowEventMap>(
    name: K,
    listener: (event: WindowEventMap[K]) => void,
  ) =>
    addEventListener(name, listener, {
      capture: true,
      signal: listeners.signal,
    });

  on('pointerdown', (event) => {
    if (event.pointerType !== 'mouse') {
      // What a finger or a pen selects is the browser's.
      if (!span()) return;
      held = null;
      getSelection()?.removeAllRanges();
      leave();
      return;
    }
    // Ctrl and a press is a Mac's other way to open the menu.
    if (event.button !== 0 || event.ctrlKey) return;
    const shown = rows.shown();
    const [row] = shown.values();
    const target = event.target as Element | null;
    // A menu or a dialog over the messages is not in their list.
    const at =
      row &&
      target &&
      listOf(row).contains(target) &&
      !target.closest('button, a, input, textarea, [role="button"]')
        ? endAt(rows, shown, event.clientX, event.clientY)
        : null;
    if (event.shiftKey && anchor && at) focus = at;
    else {
      // What is left of the browser's own is not seen: a press on it would
      // drag it away as text.
      if (span()) getSelection()?.removeAllRanges();
      anchor = at;
      focus = null;
      held = at && { x: event.clientX, y: event.clientY };
    }
    all = false;
    changed();
  });
  on('pointermove', (event) => {
    if (!held) return;
    held = { x: event.clientX, y: event.clientY };
    changed();
  });
  const release = () => {
    if (held) paint(rows.shown());
    held = null;
  };
  on('pointerup', release);
  on('pointercancel', release);
  on('keydown', (event) => {
    moved = MOVES.test(event.key) && !inField();
    // The browser moves the end of its own, and that is the selection then.
    if (moved && event.shiftKey && !held && handOver()) leave();
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey)
      return;
    const order = rows.order();
    // Where the last press was says what "all" is, as in a page.
    if (event.key.toLowerCase() !== 'a' || !anchor || inField()) return;
    if (!order.length || !rows.shown().size) return;
    event.preventDefault();
    anchor = { key: order[0]!, offset: 0, before: '', after: '' };
    focus = { key: order.at(-1)!, offset: Infinity, before: '', after: '' };
    all = true;
    changed();
  });
  // A caret the keys move (caret browsing) ends a selection. One whose row
  // left the page is in no text.
  document.addEventListener(
    'selectionchange',
    () => {
      const own = getSelection();
      if (moved && !held && own?.isCollapsed && own.anchorNode instanceof Text)
        leave();
    },
    { signal: listeners.signal },
  );
  // The browser's menu offers Copy only for a selection of its own.
  on('contextmenu', () => void handOver());
  // A field shows what is selected in it.
  on('focusin', changed);
  on('focusout', changed);
  on('copy', (event) => {
    const value = inField() || !rows.shown().size ? null : text();
    if (value === null || !event.clipboardData) return;
    event.clipboardData.setData('text/plain', value);
    event.preventDefault();
    event.stopImmediatePropagation();
  });

  function paint(shown: Map<string, HTMLElement>) {
    if (held) focus = endAt(rows, shown, held.x, held.y) ?? focus;
    const now = span();
    if (!now && !mine.size && !hiding) return;
    clear();
    hide(now !== null && shown.size > 0 && !inField());
    if (!now) return;
    for (const [key, row] of shown) {
      const at = rows.indexOf(key) ?? -1;
      if (at < now.first || at > now.last) continue;
      const range = rangeBetween(
        row,
        at === now.first ? now.from.offset : 0,
        at === now.last ? now.to.offset : Infinity,
      );
      if (!range) continue;
      mine.add(range);
      painted.add(range);
    }
  }

  return {
    paint,
    end() {
      listeners.abort();
      hide(false);
      clear();
    },
  };
}
