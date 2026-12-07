import { Scroll, View, cleanup, effect, untracked } from 'nsh';
import type { JSX, ViewRef } from 'nsh';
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

/** One dot per page, the current one filled: where you are among pages
 * swiped or picked one at a time, such as dashboards. More dots than fit
 * scroll, and the current one is kept in view. */
export function PageDots(props: PageDotsProps): JSX.Element {
  const count = () =>
    Number.isFinite(props.count) ? Math.max(0, Math.floor(props.count)) : 0;
  const pages = () => Array.from({ length: count() }, (_, page) => page);
  const label = (page: number) =>
    props.pageLabel?.(page, count()) ?? `Page ${page + 1} of ${count()}`;
  const dots = new Map<number, ViewRef>();
  const reveal = (animated: boolean) =>
    untracked(() => dots.get(props.index)?.reveal({ animated }));
  // Into view as the dots are laid out, then as the page changes.
  let first = true;
  effect(() => {
    void props.index;
    count();
    if (first) first = false;
    else reveal(true);
  });
  const keep = (page: number) => (ref: ViewRef) => {
    dots.set(page, ref);
  };
  return (
    <Scroll
      horizontal
      scrollbar={false}
      class="self-center grow-0 max-w-full"
      onLayout={() => reveal(false)}
    >
      <View class="flex-row items-center gap-1">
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
                ref={keep(page())}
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
                ref={keep(page())}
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
