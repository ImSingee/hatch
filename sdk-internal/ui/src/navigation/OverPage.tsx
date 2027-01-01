import { View, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { If } from '../core/control';
import { ShellScopeContext } from '../core/shell';
import { BackScopeContext, closeOnBack } from './back';
import { PageNavContext } from './nav-context';

/**
 * A page in place of everything a shell UI shows (its `AppShell`, tab bar
 * and all), with a back button and Android's back, for something that is in
 * none of its sections. What is under it stays as it was, out of sight and
 * out of a screen reader's reach.
 */
export function OverPage(props: {
  /** Whether the page shows. */
  open: () => boolean;
  onBack: () => void;
  /** The page: a `Page`. Built each time it opens. */
  page: () => JSX.Element;
  /** What the page covers. */
  children?: JSX.Element;
}): JSX.Element {
  const scope = ShellScopeContext();
  const back = closeOnBack(() => scope.active() && props.open(), props.onBack);
  return (
    <>
      <View
        class="flex-1 self-stretch"
        classList={{ hidden: props.open(), invisible: props.open() }}
        accessibilityElementsHidden={props.open()}
      >
        <ShellScopeContext.Provider
          value={{ ...scope, active: () => scope.active() && !props.open() }}
        >
          {props.children}
        </ShellScopeContext.Provider>
      </View>
      <If when={props.open()}>
        <View class="flex-1 self-stretch">
          <PageNavContext.Provider
            value={{ canGoBack: () => true, back: props.onBack }}
          >
            <BackScopeContext.Provider value={back}>
              {untracked(() => props.page())}
            </BackScopeContext.Provider>
          </PageNavContext.Provider>
        </View>
      </If>
    </>
  );
}
