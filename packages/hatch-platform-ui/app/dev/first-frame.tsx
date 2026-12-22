/**
 * Test fixture of both mobile clients (`clients/ios/AppTests/
 * FirstFrameTests`, `clients/android/.../FirstFrameTest`): where a stack's
 * pages are from the first layout on. NSH gives such a page its own insets
 * only once the system has placed it, and a page that follows them is drawn
 * under the status bar first. The page fills the screen, so its content is
 * as much too tall as the inset it does not know yet: the host hears each
 * height (`test.layout`).
 */
import { createNavStack, mount, NavStack, Page, Text } from '@hatch/ui';
import { View, host, safeArea } from 'nsh';

type Route = { name: 'first' | 'pushed' };

const stack = createNavStack<Route>([{ name: 'first' }]);
setTimeout(() => stack.push({ name: 'pushed' }), 1500);
setTimeout(() => host.post('test.done', { top: safeArea().top }), 3500);

mount(() => (
  <NavStack stack={stack}>
    {(route) => (
      <Page title={route.name} scroll={false}>
        <View
          class="flex-1"
          onLayout={(event) =>
            host.post('test.layout', {
              page: route.name,
              height: Math.round(event.bounds.size.height),
            })
          }
        >
          <Text>{route.name}</Text>
        </View>
      </Page>
    )}
  </NavStack>
));
