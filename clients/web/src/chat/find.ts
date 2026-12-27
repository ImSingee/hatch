/**
 * "Find in page" over a whole chat. Each message without a row in the page
 * lies there as text with `hidden="until-found"`: those above the rows
 * before the UI, those below after it, so the matches come in the chat's
 * order. The browser finds such a text and says so (`beforematch`); the UI
 * then scrolls to the message, whose row takes the text's place. A browser
 * without this finds the rows in the page alone. A screen reader does not
 * read the texts.
 */
import { listOf, textNodes } from './rows';
import type { Rows } from './rows';

export type Find = { sync(shown: Map<string, HTMLElement>): void; end(): void };

/** The list guesses the heights of rows it never drew, so one scroll may
 * miss: how often one is asked for, and how long each may take. */
const TRIES = 12;
const TRY_MS = 120;

export function createFind(
  rows: Rows,
  reveal: (key: string) => void,
  /** The browser went to a match in this message. */
  found: (key: string) => void,
): Find | null {
  if (!('onbeforematch' in document.body)) return null;

  /** In the layout, so that the browser can go to a match, but unseen. */
  const place = (name: string) => {
    const element = document.createElement('div');
    element.dataset.chatText = name;
    Object.assign(element.style, {
      position: 'fixed',
      inset: '0',
      overflow: 'hidden',
      opacity: '0',
      pointerEvents: 'none',
      zIndex: '-1',
    });
    return element;
  };
  const above = place('above');
  const below = place('below');
  document.body.prepend(above);
  document.body.append(below);
  const copies = new Map<string, HTMLElement>();
  /** The rows and texts the copies were laid out for. */
  let laid = '';
  /** The message the browser went to last. */
  let wanted: string | null = null;

  /** Scrolls until the message shows, then puts the caret at its start: the
   * browser's next find goes on from there. */
  async function show(key: string) {
    wanted = key;
    for (let tries = 0; tries < TRIES; tries += 1) {
      reveal(key);
      await new Promise((done) => setTimeout(done, TRY_MS));
      if (wanted !== key) return;
      const row = rows.shown().get(key);
      if (!row) continue;
      const box = row.getBoundingClientRect();
      const list = listOf(row).getBoundingClientRect();
      if (box.bottom <= list.top || box.top >= list.bottom) continue;
      const [first] = textNodes(row);
      if (first) getSelection()?.collapse(first, 0);
      return;
    }
  }

  function copyOf(key: string): HTMLElement {
    let copy = copies.get(key);
    if (!copy) {
      const made = document.createElement('div');
      made.setAttribute('hidden', 'until-found');
      made.addEventListener('beforematch', () => {
        found(key);
        void show(key);
        // The browser takes `hidden` away right after this event.
        setTimeout(() => made.setAttribute('hidden', 'until-found'), 0);
      });
      copies.set(key, made);
      copy = made;
    }
    const text = rows.textOf(key);
    if (copy.textContent !== text) copy.textContent = text;
    return copy;
  }

  function put(parent: HTMLElement, keys: readonly string[]) {
    const wantedHere = new Set(keys.map(copyOf));
    for (const copy of copies.values())
      if (copy.parentNode === parent && !wantedHere.has(copy)) copy.remove();
    let next = parent.firstChild;
    for (const copy of wantedHere)
      if (copy === next) next = next.nextSibling;
      else parent.insertBefore(copy, next);
  }

  return {
    sync(shown) {
      const at = [...shown.keys()].map((key) => rows.indexOf(key) ?? 0);
      const first = Math.min(...at);
      const last = Math.max(...at);
      const now = `${rows.version()} ${first} ${last}`;
      if (now === laid) return;
      laid = now;
      const order = rows.order();
      for (const [key, copy] of copies)
        if (rows.indexOf(key) === undefined) {
          copy.remove();
          copies.delete(key);
        }
      // Without a row another screen shows, where the chat is not to be met.
      put(above, at.length ? order.slice(0, first) : []);
      put(below, at.length ? order.slice(last + 1) : []);
    },
    end() {
      wanted = null;
      above.remove();
      below.remove();
    },
  };
}
