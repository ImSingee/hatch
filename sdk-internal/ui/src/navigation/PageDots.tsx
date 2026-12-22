import { Scroll, View, cleanup, effect, untracked } from 'nsh';
import type { Bounds, JSX, ScrollRef } from 'nsh';
import { Each } from '../core/control';
import { FOCUS_RING, TONE_FILL } from '../core/styles';

export type PageDotsProps = {
  /** How many pages there are. With fewer than two, nothing shows. */
  count: number;
  /** The page shown, from 0. */
  index: number;
  /** Shows page `index`. Without it the dots only show where you are. */
  onSelect?: (index: number) => void;
  /** Each dot's name for screen readers; default `Page 2 of 5`. */
  pageLabel?: (index: number, count: number) => string;
};

/** The dots' scroll view: it moves a dot to its middle, as far as its
 * content lets it. A view's `reveal` would scroll the page around the
 * dots too. */
function dotsScroll() {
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
    /** The row of dots' width. */
    filled(width: number) {
      content = width;
    },
    center(dot: { x: number; width: number }, animated: boolean) {
      if (!ref || shown <= 0) return;
      const most = Math.max(0, content - shown);
      const x = dot.x + dot.width / 2 - shown / 2;
      ref.scrollTo({ x: Math.min(most, Math.max(0, x)), animated });
    },
  };
}

/** One dot per page, the current one filled: where you are among pages
 * swiped or picked one at a time, such as dashboards. More dots than fit
 * scroll, and the current one is kept in view. */
export function PageDots(props: PageDotsProps): JSX.Element {
  const count = () =>
    Number.isFinite(props.count) ? Math.max(0, Math.floor(props.count)) : 0;
  const pages = () => Array.from({ length: count() }, (_, page) => page);
  const label = (page: number) =>
    props.pageLabel?.(page, count()) ?? `Page ${page + 1} of ${count()}`;
  // Where each dot sits in the row.
  const dots = new Map<number, { x: number; width: number }>();
  const scroll = dotsScroll();
  const reveal = (animated: boolean) =>
    untracked(() => {
      const dot = dots.get(props.index);
      if (dot) scroll.center(dot, animated);
    });
  // Into view as the dots are laid out, then as the page changes.
  let first = true;
  effect(() => {
    void props.index;
    count();
    if (first) first = false;
    else reveal(true);
  });
  const place = (page: number) => (event: { bounds: Bounds }) => {
    dots.set(page, {
      x: event.bounds.origin.x,
      width: event.bounds.size.width,
    });
    // New dots are laid out after the row that holds them.
    if (page === untracked(() => props.index)) reveal(false);
  };
  return (
    <Scroll
      ref={(ref: ScrollRef) => scroll.bind(ref)}
      horizontal
      scrollbar={false}
      keyboardShouldPersistTaps="handled"
      class="self-center grow-0 max-w-full"
      onLayout={(event) => {
        scroll.sized(event.bounds.size.width);
        reveal(false);
      }}
    >
      <View
        class="flex-row items-center gap-1"
        onLayout={(event) => {
          scroll.filled(event.bounds.size.width);
          reveal(false);
        }}
      >
        <Each of={count() > 1 ? pages() : []}>
          {(page) => {
            const at = untracked(page);
            cleanup(() => dots.delete(at));
            const dot = () =>
              `rounded-full ${
                page() === props.index
                  ? `w-4 h-1.5 ${TONE_FILL.accent}`
                  : `size-1.5 ${TONE_FILL.neutral}`
              }`;
            return props.onSelect ? (
              <View
                onLayout={place(at)}
                onPress={() => props.onSelect?.(page())}
                accessible
                focusable
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH's button element carries no selected state.
                role="button"
                accessibilityState={{ selected: page() === props.index }}
                accessibilityLabel={label(page())}
                class={`size-6 pointer-coarse:size-8 items-center justify-center rounded-full ${FOCUS_RING}`}
              >
                <View class={dot()} />
              </View>
            ) : (
              <View
                onLayout={place(at)}
                accessible
                accessibilityLabel={label(page())}
                class="size-6 items-center justify-center"
              >
                <View class={dot()} />
              </View>
            );
          }}
        </Each>
      </View>
    </Scroll>
  );
}
