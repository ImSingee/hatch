/**
 * Test fixture of the iOS client (`clients/ios/AppTests/EarlyPagesTests`):
 * stacks that change their first page in the first milliseconds, as the
 * instance picker does on a cold start and a deep link does in an App. A
 * slide that starts before UIKit has shown the first page never ends. Which
 * moment is too early differs from run to run, so there are many stacks. A
 * page says how many pages the app counts, which the user's back changes too.
 */
import {
  createNavStack,
  Each,
  If,
  mount,
  NavStack,
  Page,
  Text,
} from '@hatch/ui';
import type { NavStackState } from '@hatch/ui';
import { signal, View } from 'nsh';

type Route = { name: string };

const changes: ReadonlyArray<
  (nav: NavStackState<Route>, index: number) => void
> = [
  (nav) => nav.setRoutes([{ name: 'last' }]),
  (nav) => nav.push({ name: 'last' }),
  // Two in a row, further apart in each stack: a page pushed before UIKit
  // has shown the second is lost.
  (nav, index) => {
    nav.setRoutes([{ name: 'second' }]);
    setTimeout(() => nav.push({ name: 'last' }), 6 + index * 5);
  },
];

/** Later than the App's start, when its window is long on screen. */
const LATER = 300;
const later = signal(false);
setTimeout(() => later.set(true), LATER);

// The third row is rendered hidden and shown after its changes, as a section
// is; the last row is rendered later.
const stacks = Array.from({ length: 12 }, (_, index) => {
  const nav = createNavStack<Route>([{ name: 'first' }]);
  setTimeout(
    () => changes[index % changes.length]?.(nav, index),
    index < 9 ? index : LATER + index - 9,
  );
  return {
    nav,
    rendered: () => index < 9 || later(),
    hidden: () => index >= 6 && index < 9 && !later(),
  };
});

mount(() => (
  <View class="flex-1 flex-row flex-wrap">
    <Each of={stacks} key="index">
      {(stack) => (
        <View class="h-1/4 w-1/3" classList={{ hidden: stack().hidden() }}>
          <If when={stack().rendered()}>
            <NavStack stack={stack().nav}>
              {(route) => (
                <Page title={route.name}>
                  <Text>
                    {`${route.name} of ${stack().nav.routes().length}`}
                  </Text>
                </Page>
              )}
            </NavStack>
          </If>
        </View>
      )}
    </Each>
  </View>
));
