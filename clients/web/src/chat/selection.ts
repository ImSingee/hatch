/**
 * A selection over several messages of a chat. The browser's own loses an
 * end when that message's row leaves the page, so this one keeps both as a
 * message and an offset, paints the part that is in the page and gives
 * `copy` the messages' text. Within one message the browser's own stands.
 * With a mouse only: on a touch screen the handles are the browser's.
 */
import { listOf, rangeBetween, shownText, splitText, textNodes } from './rows';
import type { Rows } from './rows';

export type Selecting = {
  paint(shown: Map<string, HTMLElement>): void;
  /** Rows changed, and a frame may be drawn before `paint`: what they no
   * longer hold is painted again now. */
  mend(): void;
  /** "Find in page" went to this message: a selection starts there now. */
  found(key: string): void;
  end(): void;
};

/** `before` and `after` are the message's text on either side: its row may
 * be gone when they are wanted. `said` is what they were cut from. */
type End = {
  key: string;
  offset: number;
  before: string;
  after: string;
  said: string;
};

const NAME = 'hatch-chat';
const ON = 'hatch-chat-selection';

const MOVES = /^(?:Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/;

/** Without the empty lines around it; a line keeps its white space. */
const lines = (text: string) =>
  text.replace(/^(?:[^\S\n]*\n)+/, '').replace(/(?:\n[^\S\n]*)+$/, '');

const FIELD = 'input, textarea, [contenteditable]';

const inField = () => document.activeElement?.matches(FIELD) ?? false;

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
  const said = rows.textOf(key);
  return { key, offset, said, ...splitText(row, offset, said) };
}

/** Where an offset over a row's text lies in the page. */
function caretIn(row: HTMLElement, offset: number): [Text, number] | null {
  let left = offset;
  let last: Text | null = null;
  for (const node of textNodes(row)) {
    if (left <= node.length) return [node, left];
    left -= node.length;
    last = node;
  }
  return last && [last, last.length];
}

/** The offset over a row's text of a place in the page, which may lie past
 * the row: a whole paragraph ends where the next one starts. */
function offsetOf(row: HTMLElement, node: Node, offset: number): number {
  const place = document.createRange();
  place.setStart(node, offset);
  let at = 0;
  for (const text of textNodes(row)) {
    if (text === node) return at + offset;
    if (place.comparePoint(text, 0) >= 0) break;
    at += text.length;
  }
  return at;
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
  /** The other end of the word or paragraph a selection starts with: one that
   * goes up from there keeps all of it too. */
  let tail: End | null = null;
  /** The press selects such a one, which the browser has not said yet. */
  let whole = false;
  let focus: End | null = null;
  /** All of the chat, also one of a single message. */
  let all = false;
  /** The pointer, while its button is down. */
  let held: { x: number; y: number } | null = null;
  /** The last key was one that moves a caret. */
  let moved = false;
  /** Nothing was typed or found since the last press: what the browser
   * selects comes of that press. */
  let pressed = false;
  /** The browser's own selection is not drawn. */
  let hiding = false;

  /** The ends in reading order, once they lie in two messages. */
  function span() {
    if (!anchor || !focus) return null;
    if (all) {
      const last = rows.order().length - 1;
      return last < 0 ? null : { from: anchor, to: focus, first: 0, last };
    }
    const a = rows.indexOf(anchor.key);
    const b = rows.indexOf(focus.key);
    if (a === undefined || b === undefined || a === b) return null;
    return a <= b
      ? { from: anchor, to: focus, first: a, last: b }
      : { from: focus, to: tail ?? anchor, first: b, last: a };
  }

  /** Cuts the ends again where their messages say something else by now. */
  function renew(shown: Map<string, HTMLElement>) {
    for (const end of all ? [] : [anchor, tail, focus]) {
      if (!end) continue;
      const said = rows.textOf(end.key);
      if (said === end.said) continue;
      const row = shown.get(end.key);
      if (row)
        Object.assign(end, { said, ...splitText(row, end.offset, said) });
      // The start of a message, as select all leaves it, needs no row.
      else if (end.offset === 0) Object.assign(end, { said, after: said });
    }
  }

  function text(): string | null {
    const now = span();
    if (!now) return null;
    const shown = rows.shown();
    renew(shown);
    const between = (from: number, to: number) =>
      rows
        .order()
        .slice(from, to)
        .map((key) =>
          rows.grows(key)
            ? rows.textOf(key)
            : shownText(shown.get(key), rows.textOf(key)),
        );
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

  function startAt(end: End | null) {
    anchor = end;
    tail = null;
    whole = false;
  }

  /** Starts with the word or paragraph the browser selected for a press. */
  function takeWhole() {
    const row = whole && anchor && rows.shown().get(anchor.key);
    const own = getSelection();
    if (!row || !own || own.isCollapsed) return;
    const range = own.getRangeAt(0);
    if (!range.intersectsNode(row)) return;
    const { key } = anchor!;
    const said = rows.textOf(key);
    const end = (node: Node, at: number): End => {
      const offset = offsetOf(row, node, at);
      return { key, offset, said, ...splitText(row, offset, said) };
    };
    startAt(end(range.startContainer, range.startOffset));
    tail = end(range.endContainer, range.endOffset);
    changed();
  }

  function leave() {
    focus = null;
    all = false;
    changed();
  }

  /** Whether the browser's own selection is text beside the chat: neither in
   * its list nor one of the texts for find, whose message `found` names. */
  function ownBeside({ anchorNode, isCollapsed }: Selection): boolean {
    const [row] = rows.shown().values();
    const at = anchorNode instanceof Text ? anchorNode.parentElement : null;
    return Boolean(
      row &&
      at &&
      !isCollapsed &&
      !inField() &&
      !listOf(row).contains(at) &&
      !at.closest('[data-chat-text]'),
    );
  }

  /** The browser's own selection, if it lies in the text of one message. */
  function ownInRow(own: Selection): End | null {
    const { anchorNode, focusNode } = own;
    for (const [key, row] of own.isCollapsed ? [] : rows.shown()) {
      const nodes: Node[] = textNodes(row);
      const at = nodes.indexOf(anchorNode!);
      if (at < 0 || !nodes.includes(focusNode!)) continue;
      const offset = nodes
        .slice(0, at)
        .reduce((sum, node) => sum + (node as Text).length, own.anchorOffset);
      const said = rows.textOf(key);
      return { key, offset, said, ...splitText(row, offset, said) };
    }
    return null;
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

  const press = (event: PointerEvent) => {
    pressed = true;
    // The UI takes this one itself, as on its scroll bar.
    if (event.defaultPrevented) return;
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
    // What was pressed may have left the page since: the UI came first.
    const path = event.composedPath();
    // A menu or a dialog over the messages is not in their list.
    const inside = path.slice(0, row ? path.indexOf(listOf(row)) + 1 : 0);
    const at =
      inside.length &&
      !inside.some((target) =>
        (target as Element).matches?.(
          'button, a, input, textarea, [role="button"]',
        ),
      )
        ? endAt(rows, shown, event.clientX, event.clientY)
        : null;
    if (event.shiftKey && anchor && at) {
      focus = at;
      // Within one message the browser selects, from its own caret. That is
      // elsewhere after select all, and once the row has left the page. This
      // press may still be dragged into that message.
      const row = shown.get(anchor.key);
      const up =
        at.key === anchor.key
          ? at.offset < anchor.offset
          : (rows.indexOf(at.key) ?? 0) < (rows.indexOf(anchor.key) ?? 0);
      const from = row && caretIn(row, (up && tail ? tail : anchor).offset);
      if (from) getSelection()?.collapse(...from);
    } else {
      // What is left of the browser's own is not seen: a press on it would
      // drag it away as text.
      if (span()) getSelection()?.removeAllRanges();
      startAt(at);
      focus = null;
    }
    held = at && { x: event.clientX, y: event.clientY };
    all = false;
    changed();
  };
  // After the UI's own listeners.
  addEventListener('pointerdown', press, { signal: listeners.signal });
  // The browser selects right after this.
  on('mousedown', ({ button, detail, shiftKey }) => {
    whole = held !== null && button === 0 && detail > 1 && !shiftKey;
  });
  on('pointermove', (event) => {
    if (!held) return;
    // Before the browser takes its own further.
    takeWhole();
    held = { x: event.clientX, y: event.clientY };
    changed();
  });
  const release = () => {
    if (held) paint(rows.shown());
    held = null;
  };
  on('pointerup', release);
  on('pointercancel', release);
  // The browser's find bar takes the focus.
  on('blur', ({ target }) => {
    if (target === window) pressed = false;
  });
  on('keydown', (event) => {
    pressed = false;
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
    const end = { before: '', after: '', said: '' };
    startAt({ ...end, key: order[0]!, offset: 0 });
    focus = { ...end, key: order.at(-1)!, offset: Infinity };
    all = true;
    changed();
  });
  // What the browser found is the selection then, and Shift and a press go on
  // from it. A caret the keys move (caret browsing) ends a selection; one
  // whose row left the page is in no text.
  document.addEventListener(
    'selectionchange',
    () => {
      takeWhole();
      const own = getSelection();
      const found = own && !pressed && !held ? own : null;
      const match = found && ownInRow(found);
      if (match || (found && ownBeside(found))) {
        startAt(match);
        leave();
      } else if (
        moved &&
        !held &&
        own?.isCollapsed &&
        own.anchorNode instanceof Text
      )
        leave();
    },
    { signal: listeners.signal },
  );
  // The browser's menu offers Copy only for a selection of its own, and Paste
  // for a caret in a field.
  on('contextmenu', ({ target }) => {
    pressed = true;
    if (!inField() && !(target instanceof Element && target.closest(FIELD)))
      handOver();
  });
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
    draw(shown);
  }

  function draw(shown: Map<string, HTMLElement>) {
    const now = span();
    if (!now && !mine.size && !hiding) return;
    clear();
    hide(now !== null && shown.size > 0 && !inField());
    if (!now) return;
    renew(shown);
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
    mend() {
      // A range whose text left the page ends in the element that held it.
      for (const { startContainer, endContainer } of mine) {
        if (startContainer instanceof Text && endContainer instanceof Text)
          continue;
        draw(rows.shown());
        return;
      }
    },
    found(key) {
      const said = rows.textOf(key);
      startAt({ key, offset: 0, before: '', after: said, said });
      leave();
    },
    end() {
      listeners.abort();
      hide(false);
      clear();
    },
  };
}
