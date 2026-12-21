/** The host's view of an App session: the native component a host
 * registers for `apps.attach` (`APP_SURFACE_COMPONENT`). Where no host
 * registered it (`nsh run`, `nsh test`), NSH renders an empty view. */
import { nativeComponent } from 'nsh';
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
      testID={props.viewId}
      class="flex-1 self-stretch"
      onLayout={props.onLayout}
    />
  );
}
