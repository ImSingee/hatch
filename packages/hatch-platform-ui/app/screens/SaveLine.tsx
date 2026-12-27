import { View } from 'nsh';
import { t } from 'nsh/i18n';
import { Button, If, Row, Text } from '@hatch/ui';
import { errorText } from './context';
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
}) {
  const { setting } = props;
  return (
    <Row gap="md" align="center" wrap>
      <Button
        label={props.label}
        loading={setting.saving()}
        disabled={!setting.changed() || props.invalid === true}
        onPress={() => void setting.save()}
      />
      {/* There from the start: screen readers hear what changes in it. */}
      <View class="shrink" accessibilityLiveRegion="polite">
        <If when={setting.saved()}>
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
