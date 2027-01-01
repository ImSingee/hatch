/** How old the model catalog is, on a desk: one line over the providers. */
import { Text, View, signal } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton, Popover } from 'nsh/base';
import { t } from 'nsh/i18n';
import { Button, Icon, IconRefresh, Tooltip } from '@hatch/ui';
import { IconAdjustments } from './icons';
import type { CatalogStatus } from '../../core/providers';
import { agoText } from '../context';
import { stampText } from './parts';

export function CatalogBar(props: {
  status: CatalogStatus;
  line: string;
  checking: boolean;
  onCheck: () => void;
  settings: () => JSX.Element;
}) {
  const open = signal(false);
  return (
    <View class="flex-row flex-wrap items-center justify-between gap-3 self-stretch rounded-(--radius-lg) border border-hairline bg-card py-2.5 pl-4 pr-3">
      <View class="min-w-0 flex-1 items-start" style={{ flexBasis: 240 }}>
        <Tooltip label={stampText(props.status.changedAt)}>
          <Text class="text-body font-heading text-foreground">
            {t('web.providers.catalog.title', {
              time: agoText(props.status.changedAt),
            })}
          </Text>
        </Tooltip>
        <Text
          class={`text-caption ${props.status.lastError ? 'text-danger-strong' : 'text-muted-foreground'}`}
        >
          {props.status.lastError
            ? t('providers.catalog.lastError', {
                error: props.status.lastError,
              })
            : props.line}
        </Text>
      </View>
      <View class="flex-row items-center gap-1">
        <Button
          size="sm"
          kind="subtle"
          icon={IconRefresh}
          label={t('providers.catalog.check')}
          loading={props.checking}
          onPress={props.onCheck}
        />
        <Popover
          open={open()}
          onOpenChange={(event) => open.set(event.open)}
          align="end"
          offset={6}
          popupClass="w-80 rounded-(--radius-lg) border border-hairline bg-popover p-4 shadow-dock"
          trigger={
            <BaseButton
              class="size-8 items-center justify-center rounded-(--radius-sm) hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring"
              accessibilityLabel={t('providers.catalog.settings')}
              onPress={() => open.set(!open())}
            >
              <Icon icon={IconAdjustments} size="lg" tone="muted" />
            </BaseButton>
          }
        >
          {props.settings()}
        </Popover>
      </View>
    </View>
  );
}
