/**
 * Where the parts of the desk's home go, as the React UI places them: the
 * greeting and the row over the widgets, then the widgets; on the widest desk
 * a column of today and one for a chat beside them; while editing the panel
 * of widgets to add beside them, or under them. The widgets keep their parent
 * in every arrangement, so none of them starts again.
 */
import { Scroll, View } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import { If, memo } from '@hatch/ui';
import { currentPane } from '@hatch/ui/surfaces';

/** From here on there is a column on each side of the widgets. */
export const ULTRAWIDE = 1920;
/** Up to here the row over the widgets is under the greeting. */
export const STACKED = 768;
/** Up to here the editor's panel is under the widgets. */
const PANEL_BELOW = 1024;

export function DeskLayout(props: {
  editing: boolean;
  heading: () => JSX.Element;
  toolbar: () => JSX.Element;
  /** In place of both while editing. */
  editor: () => JSX.Element;
  panel: () => JSX.Element;
  today: () => JSX.Element;
  companion: () => JSX.Element;
  children: JSX.Element;
}) {
  const pane = currentPane();
  const ultra = memo(() => pane.width() >= ULTRAWIDE);
  const stacked = memo(() => pane.width() <= STACKED);
  const below = memo(() => pane.width() <= PANEL_BELOW);
  /** The columns fill the desk's height, and the widgets scroll alone. */
  const columns = () => ultra() && !props.editing;
  /** What is written in the chat stays in a narrower window. */
  const hadRoom = memo((had?: boolean): boolean => had === true || columns());
  return (
    <Scroll
      class="flex-1 self-stretch"
      contentClass="grow"
      scrollable={!columns()}
      contentStyle={columns() ? { height: '100%' } : undefined}
      accessibilityLabel={t('web.window.desk')}
      keyboardShouldPersistTaps="handled"
    >
      <View
        class={`w-full self-center ${columns() ? 'flex-1 flex-row gap-7 pt-8 pb-6' : stacked() ? 'px-4 pb-4 pt-6' : 'pb-6 pt-7'} ${props.editing && !below() ? 'flex-row items-start gap-6' : props.editing ? 'gap-6' : ''}`}
        style={{
          maxWidth: props.editing ? 1680 : ultra() ? 2000 : 1520,
          minHeight: 0,
          ...(stacked()
            ? {}
            : {
                paddingLeft: Math.min(40, Math.max(16, pane.width() * 0.03)),
                paddingRight: Math.min(40, Math.max(16, pane.width() * 0.03)),
              }),
        }}
      >
        <View
          class={`min-w-0 ${props.editing ? 'gap-6' : columns() ? 'gap-5' : stacked() ? 'gap-5' : 'gap-7'} ${props.editing && below() ? 'self-stretch' : 'flex-1'}`}
          style={{ minHeight: 0 }}
        >
          <If
            when={!props.editing}
            else={<View class="self-stretch">{props.editor()}</View>}
          >
            <View
              class={
                stacked()
                  ? 'gap-4 self-stretch'
                  : `flex-row items-end self-stretch ${columns() ? 'gap-7' : 'gap-4'}`
              }
            >
              <View
                class={`min-w-0 ${columns() || stacked() ? '' : 'flex-1'}`}
                style={{ width: columns() ? 380 : undefined }}
              >
                {props.heading()}
              </View>
              <View
                class={`min-w-0 ${columns() ? 'flex-1' : ''}`}
                style={{ flexShrink: 0 }}
              >
                {props.toolbar()}
              </View>
            </View>
          </If>
          <View
            class={columns() ? 'flex-1 flex-row gap-7' : ''}
            style={{ minHeight: 0 }}
          >
            <If when={columns()}>
              <View style={{ width: 380 }}>{props.today()}</View>
            </If>
            <Scroll
              class={columns() ? '-m-2 flex-1' : 'grow-0 self-stretch'}
              contentClass={columns() ? 'p-2' : ''}
              style={columns() ? undefined : { overflow: 'visible' }}
              scrollable={columns()}
              accessibilityLabel={t('web.shell.widgets')}
            >
              {props.children}
            </Scroll>
          </View>
        </View>
        <If when={props.editing}>
          <View
            class={below() ? 'self-stretch' : ''}
            style={{ width: below() ? undefined : 340 }}
          >
            {props.panel()}
          </View>
        </If>
        <If when={hadRoom()}>
          <View
            class={columns() ? '' : 'hidden'}
            style={{ width: 420, minHeight: 0 }}
          >
            {props.companion()}
          </View>
        </If>
      </View>
    </Scroll>
  );
}
