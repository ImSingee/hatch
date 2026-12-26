/**
 * The component that takes an open chat's text (`CHAT_TEXT_COMPONENT`):
 * with it the browser finds, selects and copies all of a chat, of which
 * NSH's list keeps only the rows near the screen in the page. It is there as
 * long as the chat is, so no text stays behind.
 */
import type { NativeComponentView, ComponentContext } from '../player';
import { createFind } from './find';
import { createRows } from './rows';
import { createSelecting } from './selection';

export function createChatText({
  emit,
}: ComponentContext): NativeComponentView {
  const rows = createRows();
  const selecting = createSelecting(rows, soon);
  const find = createFind(
    rows,
    (key) => emit('reveal', key),
    (key) => selecting?.found(key),
  );

  let due = 0;
  function soon() {
    due ||= requestAnimationFrame(() => {
      due = 0;
      const shown = rows.shown();
      find?.sync(shown);
      selecting?.paint(shown);
    });
  }

  // Rows come and go as the list scrolls, and with the screens.
  const watcher = new MutationObserver((changes) => {
    if (
      changes.some(
        ({ target }) => !(target as Element).closest?.('[data-chat-text]'),
      )
    ) {
      selecting?.mend();
      soon();
    }
  });
  if (find || selecting) {
    watcher.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-testid', 'style', 'class', 'inert'],
    });
    addEventListener('scroll', soon, true);
  }

  return {
    element: document.createElement('div'),
    setProp(name, value) {
      rows.set(name, value);
      soon();
    },
    destroy() {
      cancelAnimationFrame(due);
      watcher.disconnect();
      removeEventListener('scroll', soon, true);
      find?.end();
      selecting?.end();
    },
  };
}
