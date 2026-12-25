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

/** How long a step stays after its last height, for a second one to come. */
const QUIET = 1500;

const stack = createNavStack<{ name: string }>([{ name: 'first' }]);
const step = signal<Step>('first');
const strip = () => step() === 'strip';

/** What follows each step. */
const next: Record<Step, () => void> = {
  first: () => {
    step.set('pushed');
    stack.push({ name: 'pushed' });
  },
  pushed: () => step.set('strip'),
  strip: () => step.set('gone'),
  gone: () => host.post('test.done', { top: safeArea().top }),
};

// A step ends once it was laid out and then kept its height: a slow machine
// takes seconds to show a page. One that is never laid out stays, and the
// test's own time limit ends it.
let quiet: ReturnType<typeof setTimeout> | undefined;
const heard = (height: number) => {
  const at = untracked(step);
  host.post('test.layout', { page: at, height });
  clearTimeout(quiet);
  quiet = setTimeout(next[at], QUIET);
};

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
                    heard(Math.round(event.bounds.size.height));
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
