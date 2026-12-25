import type { ScrollRef } from 'nsh';

/** A row that scrolls sideways: it moves one of its items to its middle, as
 * far as its content lets it. A view's `reveal` would scroll the page around
 * the row too. */
export function rowScroll() {
  let ref: ScrollRef | undefined;
  let shown = 0;
  let content = 0;
  return {
    bind(next: ScrollRef) {
      ref = next;
    },
    /** The scroll view's width. */
    sized(width: number) {
      shown = width;
    },
    /** The width of the row inside it. */
    filled(width: number) {
      content = width;
    },
    center(item: { x: number; width: number }, animated: boolean) {
      if (!ref || shown <= 0) return;
      const most = Math.max(0, content - shown);
      const x = item.x + item.width / 2 - shown / 2;
      ref.scrollTo({ x: Math.min(most, Math.max(0, x)), animated });
    },
  };
}
