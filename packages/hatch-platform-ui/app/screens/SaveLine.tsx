import { View, effect, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { Button, If, Row, Text, Toast } from '@hatch/ui';
import { errorText } from './context';
import { DeskModeContext } from './desk-mode';
import type { Setting } from './setting';

/** The end of the fields of one setting: Save, and what became of it. */
export function SaveLine(props: {
  setting: Pick<
    Setting<unknown>,
    'changed' | 'saving' | 'saved' | 'failed' | 'save'
  >;
  /** "Save nickname": a page has several. */
  label: string;
  /** What is typed cannot be saved. */
  invalid?: boolean;
  /** What a desk says once it is saved, in a toast. */
  done?: string;
}) {
  const { setting } = props;
  const desk = DeskModeContext();
  effect(() => {
    if (!setting.saved()) return;
    const done = untracked(() => (desk() ? props.done : undefined));
    if (done) Toast.success(done);
  });
  return (
    <Row gap="md" align="center" wrap>
      <Button
        label={props.label}
        kind={desk() ? 'primary' : 'default'}
        loading={setting.saving()}
        disabled={!setting.changed() || props.invalid === true}
        onPress={() => void setting.save()}
      />
      {/* There from the start: screen readers hear what changes in it. */}
      <View class="shrink" accessibilityLiveRegion="polite">
        <If when={setting.saved() && !(desk() && props.done)}>
          <Text size="sm" tone="muted">
            {t('save.saved')}
          </Text>
        </If>
        <If when={setting.failed()}>
          {(error) => (
            <Text size="sm" tone="danger">
              {errorText(error())}
            </Text>
          )}
        </If>
      </View>
    </Row>
  );
}
