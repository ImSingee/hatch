import { View, context, windowSize } from 'nsh';
import type { JSX } from 'nsh';
import { windowSides } from '../core/corner';

/** How far a page is from the start of the pane around it, for the parts of a
 * page in two columns (reactive). */
export const GroundOffsetContext = context<() => number>(() => 0);

/**
 * The Desk's ground on a phone: three quiet shapes behind a page. With
 * `offset` it is the part of the window's that starts that many points from
 * its left edge: what stands beside the page then goes on with it.
 */
export function PhoneGround(props: {
  /** `null`: the shapes are the page's own. */
  offset?: () => number | null;
}): JSX.Element {
  const offset = () => props.offset?.() ?? null;
  return (
    <View
      class="absolute inset-0 overflow-hidden bg-background"
      style={{ pointerEvents: 'none' }}
      importantForAccessibility="no-hide-descendants"
    >
      <View
        class="absolute inset-y-0"
        style={
          offset() === null
            ? { left: 0, right: 0 }
            : { left: -(offset() ?? 0), width: windowSize().width }
        }
      >
        <View class="absolute -top-37.5 -right-42.5 size-110 rounded-full bg-ground-accent" />
        <View
          class="absolute -bottom-25 -left-35 h-80 w-90 bg-ground-warm"
          style={{ borderRadius: 90, transform: [{ rotate: '-12deg' }] }}
        />
        <View
          class="absolute top-130 -right-17.5 size-47.5 bg-ground-fresh"
          style={{ borderRadius: 48, transform: [{ rotate: '18deg' }] }}
        />
      </View>
    </View>
  );
}

/** Where a page `inner` points into its pane starts in the window. */
export function windowOffset(inner: number): number {
  return windowSides().left + inner;
}
