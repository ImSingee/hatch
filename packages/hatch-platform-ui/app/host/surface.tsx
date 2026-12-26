/** The host's view of an App session: the native component a host
 * registers for `apps.attach` (`APP_SURFACE_COMPONENT`). Where no host
 * registered it (`nsh run`, `nsh test`), NSH renders an empty view. */
import { nativeComponent, platform } from 'nsh';
import type { JSX } from 'nsh';
import { APP_SURFACE_COMPONENT } from './contract';

const AppSurface = nativeComponent<{ viewId: string }>(APP_SURFACE_COMPONENT, {
  props: ['viewId'],
});

export function NativeSurface(props: {
  viewId: string;
  onLayout: () => void;
}): JSX.Element {
  return (
    <AppSurface
      viewId={props.viewId}
      // The id the host attaches the session to, also as the view's test
      // id: headless tests find the view a session shows in by it, since
      // they see a native view by its test id only. It is random and names
      // nothing a user reads.
      testID={props.viewId}
      class="flex-1 self-stretch"
      // Tab goes into the App from what stands around it. Only where a key
      // leads out of a native one again: F6 on Windows.
      focusable={platform.os === 'windows' || undefined}
      onLayout={props.onLayout}
    />
  );
}
