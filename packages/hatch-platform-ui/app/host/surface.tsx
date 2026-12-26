/** The native components a host registers: its view of an App session, for
 * `apps.attach` (`APP_SURFACE_COMPONENT`), and what takes a chat's text
 * (`CHAT_TEXT_COMPONENT`). Where no host registered one (`nsh run`,
 * `nsh test`), NSH renders an empty view. */
import { nativeComponent, platform } from 'nsh';
import type { JSX } from 'nsh';
import { APP_SURFACE_COMPONENT, CHAT_TEXT_COMPONENT } from './contract';
import type { ChatText } from './contract';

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

const ChatTextView = nativeComponent<ChatText, { reveal: unknown }>(
  CHAT_TEXT_COMPONENT,
  { props: ['rows', 'keys', 'texts', 'live'], events: ['reveal'] },
);

export function NativeChatText(
  props: ChatText & { onReveal: (key: string) => void },
): JSX.Element {
  return (
    <ChatTextView
      rows={props.rows}
      keys={props.keys}
      texts={props.texts}
      live={props.live}
      testID={`${props.rows}/`}
      // Under the thread. A view of no size cannot be named in a test.
      class="absolute size-px"
      onReveal={(key) => {
        if (typeof key === 'string') props.onReveal(key);
      }}
    />
  );
}
