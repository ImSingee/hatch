/** What the dialogs of the AI providers show on a desk. */
import { Scroll, Text, View, untracked } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import { Badge, Each, IconButton, IconX, If, Tooltip } from '@hatch/ui';
import type { ModelChoice, ProviderPreset } from '../../core/providers';
import { tokensText } from '../provider-parts';
import { ProviderMark } from './ProviderMark';

function Tile(props: {
  catalogId: string | null;
  name: string;
  text: string;
  onPress: () => void;
}) {
  return (
    <BaseButton
      class="min-w-0 flex-row items-center gap-2.5 rounded-(--radius-md) border border-hairline p-2.5 hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring"
      onPress={props.onPress}
    >
      <ProviderMark catalogId={props.catalogId} size={32} />
      <View class="min-w-0 flex-1">
        <Text class="truncate text-body font-heading text-foreground">
          {props.name}
        </Text>
        <Text class="truncate text-caption text-muted-foreground">
          {props.text}
        </Text>
      </View>
    </BaseButton>
  );
}

/** The providers the catalog knows, and any other one last. */
export function PresetTiles(props: {
  presets: readonly ProviderPreset[];
  hostOf: (url: string) => string;
  onPick: (preset: ProviderPreset | null) => void;
}) {
  return (
    <Scroll style={{ maxHeight: 380 }}>
      <View
        class="grid gap-2.5"
        style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))' }}
      >
        <Each of={props.presets} key={(one) => one.id}>
          {(one) => (
            <Tile
              catalogId={one().id}
              name={one().name}
              text={props.hostOf(one().baseUrl)}
              onPress={() => props.onPick(untracked(one))}
            />
          )}
        </Each>
        <Tile
          catalogId={null}
          name={t('providers.gallery.custom')}
          text={t('providers.gallery.customDescription')}
          onPress={() => props.onPick(null)}
        />
      </View>
    </Scroll>
  );
}

/** The models a new provider starts with. */
export function PickedModels(props: {
  models: readonly ModelChoice[];
  disabled: boolean;
  onRemove: (modelId: string) => void;
}) {
  return (
    <If when={props.models.length > 0}>
      <Scroll
        class="self-stretch rounded-(--radius-md) border border-hairline"
        contentClass="p-1"
        style={{ maxHeight: 260 }}
      >
        <Each of={props.models} key={(model) => model.modelId}>
          {(model) => (
            <View class="flex-row items-center gap-3 rounded-(--radius-sm) px-2.5 py-1 hover:bg-surface-hover">
              <View class="min-w-0 flex-1 flex-row items-center gap-3">
                <Text class="text-body font-label text-foreground">
                  {model().name}
                </Text>
                <Text class="min-w-0 shrink truncate font-mono text-caption text-muted-foreground">
                  {model().modelId}
                </Text>
                <If when={model().limits.contextWindow}>
                  {(size) => (
                    <Text class="rounded-(--radius-xs) bg-muted px-1.5 text-caption font-label text-muted-foreground">
                      {tokensText(size())}
                    </Text>
                  )}
                </If>
                <If when={!model().catalogRef}>
                  <Tooltip label={t('web.providers.model.notInCatalogTooltip')}>
                    <Badge tone="accent" label={t('providers.model.custom')} />
                  </Tooltip>
                </If>
              </View>
              <IconButton
                size="sm"
                icon={IconX}
                label={t('web.providers.model.removeNamed', {
                  name: model().name,
                })}
                disabled={props.disabled}
                onPress={() => props.onRemove(untracked(model).modelId)}
              />
            </View>
          )}
        </Each>
      </Scroll>
    </If>
  );
}
