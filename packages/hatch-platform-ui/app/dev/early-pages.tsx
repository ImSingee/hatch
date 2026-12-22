/**
 * Test fixture of the iOS client (`clients/ios/AppTests/EarlyPagesTests`):
 * stacks that change their first page in the first milliseconds, as the
 * instance picker does on a cold start and a deep link does in an App. A
 * slide that starts before UIKit has shown the first page never ends. Which
 * moment is too early differs from run to run, so there are many stacks.
 */
import { createNavStack, Each, mount, NavStack, Page, Text } from '@hatch/ui';
import type { NavStackState } from '@hatch/ui';
import { View } from 'nsh';

type Route = { name: string };

const changes: ReadonlyArray<(nav: NavStackState<Route>) => void> = [
  (nav) => nav.setRoutes([{ name: 'last' }]),
  (nav) => nav.push({ name: 'last' }),
  // Two in a row: the second must not slide too early either.
  (nav) => {
    nav.setRoutes([{ name: 'second' }]);
    setTimeout(() => nav.push({ name: 'last' }), 6);
  },
];

const stacks = Array.from({ length: 12 }, (_, index) => {
  const nav = createNavStack<Route>([{ name: 'first' }]);
  setTimeout(() => changes[index % changes.length]?.(nav), index);
  return nav;
});

mount(() => (
  <View class="flex-1 flex-row flex-wrap">
    <Each of={stacks} key={(nav) => stacks.indexOf(nav)}>
      {(nav) => (
        <View class="h-1/4 w-1/3">
          <NavStack stack={nav()}>
            {(route) => (
              <Page title={route.name}>
                <Text>{route.name}</Text>
              </Page>
            )}
          </NavStack>
        </View>
      )}
    </Each>
  </View>
));
