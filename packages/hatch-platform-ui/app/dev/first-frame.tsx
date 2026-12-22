/**
 * Test fixture of both mobile clients (`clients/ios/AppTests/
 * FirstFrameTests`, `clients/android/.../FirstFrameTest`): where a stack's
 * pages are from the first layout on. NSH gives such a page its own insets
 * only once the system has placed it, and a page that follows them is drawn
 * under the status bar first. The page fills the screen, so its content is
 * as much too tall as the inset it does not know yet: the host hears each
 * height (`test.layout`).
 *
 * Then a strip over the status bar, as an announcement's, comes and goes
 * above the stack: the page has one new height each time.
 */
import {
  createNavStack,
  If,
  mount,
  NavStack,
  Page,
  signal,
  Text,
} from '@hatch/ui';
import { currentPane, PaneLayout } from '@hatch/ui/surfaces';
import { View, host, safeArea, untracked } from 'nsh';

type Step = 'first' | 'pushed' | 'strip' | 'gone';

const stack = createNavStack<{ name: string }>([{ name: 'first' }]);
const step = signal<Step>('first');
const strip = () => step() === 'strip';

setTimeout(() => {
  step.set('pushed');
  stack.push({ name: 'pushed' });
}, 1500);
setTimeout(() => step.set('strip'), 3500);
setTimeout(() => step.set('gone'), 5000);
setTimeout(() => host.post('test.done', { top: safeArea().top }), 6500);

mount(() => {
  const pane = currentPane();
  return (
    <View class="flex-1">
      <If when={strip()}>
        <View style={{ height: safeArea().top + 44 }} />
      </If>
      <View class="flex-1 self-stretch">
        <PaneLayout
          width={pane.width}
          fold={pane.fold}
          corner={!strip()}
          belowTop={strip()}
        >
          <NavStack stack={stack}>
            {(route) => (
              <Page title={route.name} scroll={false}>
                <View
                  class="flex-1"
                  onLayout={(event) => {
                    // The page on top only.
                    if (route !== untracked(stack.routes).at(-1)) return;
                    host.post('test.layout', {
                      page: untracked(step),
                      height: Math.round(event.bounds.size.height),
                    });
                  }}
                >
                  <Text>{route.name}</Text>
                </View>
              </Page>
            )}
          </NavStack>
        </PaneLayout>
      </View>
    </View>
  );
});
