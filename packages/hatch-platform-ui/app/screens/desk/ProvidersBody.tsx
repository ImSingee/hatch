/** The AI providers on a desk: the catalog, the models Apps use by default,
 * and a card for each provider with its models. */
import { Text, View, platform, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  Button,
  Each,
  Icon,
  IconArrowDown,
  IconArrowUp,
  IconButton,
  IconPencil,
  IconPlus,
  IconRobot,
  IconTrash,
  If,
  Menu,
  Switch,
  Tooltip,
} from '@hatch/ui';
import { IconPlugConnected } from './icons';
import { Spinner } from '@hatch/ui/surfaces';
import type { MenuEntry } from '@hatch/ui';
import type {
  AppDefaults,
  CatalogStatus,
  ModelChoice,
  Provider,
  ProviderModel,
  ProviderRequests,
} from '../../core/providers';
import type { Ctx } from '../context';
import type { EditedModel } from '../model-form';
import { ModelSearch } from '../model-search';
import { Movable } from '../Movable';
import type { Side } from '../Movable';
import { ModelCatalog } from '../provider-catalog';
import { DefaultModels } from '../provider-defaults';
import { tokensText } from '../provider-parts';
import type { Read } from '../read';
import type { createRowWork } from '../work';
import { Grip, GroupCard, RedIconButton } from './kit';
import { ProviderMark } from './ProviderMark';

type Work = ReturnType<typeof createRowWork>;

type Actions = {
  work: Work;
  tests: Work;
  requests: ProviderRequests;
  onEdit: (provider: Provider) => void;
  onTest: (provider: Provider) => void;
  onRemove: (provider: Provider) => void;
  onSwitch: (provider: Provider, on: boolean) => void;
  onEditModel: (edited: EditedModel) => void;
  onRemoveModel: (model: ProviderModel) => void;
  onSwitchModel: (
    provider: Provider,
    model: ProviderModel,
    on: boolean,
  ) => void;
  onPick: (provider: Provider, choice: ModelChoice) => void;
  /** `list`: the provider whose models they are; `''`: the providers. */
  onMove: (list: string, id: string, by: -1 | 1) => void;
  onPlace: (list: string, id: string, side: Side, other: string) => void;
};

export function ProvidersBody(
  props: Actions & {
    ctx: Ctx;
    providers: () => readonly Provider[];
    catalog: Read<CatalogStatus>;
    defaults: Read<AppDefaults>;
    onCatalogChanged: () => void;
    onAdd: () => void;
  },
) {
  return (
    <View class="gap-4 self-stretch">
      <ModelCatalog
        ctx={props.ctx}
        requests={props.requests}
        read={props.catalog}
        onChanged={props.onCatalogChanged}
      />
      <If
        when={props.providers().length > 0}
        else={<NoProviders onAdd={props.onAdd} />}
      >
        <DefaultModels requests={props.requests} read={props.defaults} />
        <View class="gap-3">
          <Each of={props.providers()} key={(provider) => provider.id}>
            {(provider) => (
              <Movable
                kind="provider"
                along="down"
                id={untracked(provider).id}
                onPlace={(id, side) =>
                  props.onPlace('', id, side, untracked(provider).id)
                }
              >
                <ProviderCard {...props} provider={provider} />
              </Movable>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

function NoProviders(props: { onAdd: () => void }) {
  return (
    <View class="items-center gap-3 px-4 py-16">
      <View class="size-13 items-center justify-center rounded-full bg-primary-tint">
        <Icon icon={IconRobot} size="2xl" tone="accent" />
      </View>
      <Text class="mt-2 text-center text-body-lg font-heading text-foreground">
        {t('providers.emptyTitle')}
      </Text>
      <Text
        class="text-center text-body text-muted-foreground"
        style={{ maxWidth: 420 }}
      >
        {t('providers.emptyDescription')}
      </Text>
      <View class="mt-3">
        <Button
          kind="primary"
          icon={IconPlus}
          label={t('providers.add')}
          onPress={props.onAdd}
        />
      </View>
    </View>
  );
}

/** Where nothing can be dragged, the menu moves it. */
const moves = (move: (by: -1 | 1) => void): MenuEntry[] =>
  platform.desktop
    ? []
    : [
        {
          icon: IconArrowUp,
          label: t('providers.moveUp'),
          onSelect: () => move(-1),
        },
        {
          icon: IconArrowDown,
          label: t('providers.moveDown'),
          onSelect: () => move(1),
        },
      ];

function ProviderCard(props: Actions & { provider: () => Provider }) {
  const { provider } = props;
  const entries = (): MenuEntry[] => [
    {
      icon: IconPencil,
      label: t('providers.edit'),
      onSelect: () => props.onEdit(untracked(provider)),
    },
    {
      icon: IconPlugConnected,
      label: t('providers.test'),
      disabled: !provider().hasApiKey || props.tests.busy(provider().id),
      onSelect: () => props.onTest(untracked(provider)),
    },
    ...moves((by) => props.onMove('', untracked(provider).id, by)),
    'separator',
    {
      icon: IconTrash,
      label: t('providers.remove'),
      destructive: true,
      onSelect: () => props.onRemove(untracked(provider)),
    },
  ];
  return (
    <GroupCard padded>
      <View>
        <View class="flex-row items-start justify-between gap-4">
          <View class="min-w-0 flex-1 flex-row items-center gap-3">
            <Grip
              name={provider().name}
              onMove={(by) => props.onMove('', untracked(provider).id, by)}
            />
            <ProviderMark
              catalogId={provider().catalogProviderId}
              apiType={provider().apiType}
            />
            <View class="min-w-0 flex-1 gap-0.5">
              <View class="min-w-0 flex-row items-center gap-2">
                <Text
                  // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
                  role="header"
                  accessibilityLevel={2}
                  class="min-w-0 shrink truncate text-body-lg font-heading text-foreground"
                >
                  {provider().name}
                </Text>
                {provider().enabled ? null : (
                  <Badge label={t('providers.off')} />
                )}
                {provider().hasApiKey ? null : (
                  <Badge label={t('providers.noApiKey')} tone="warning" />
                )}
              </View>
              <Text class="truncate text-caption text-muted-foreground">
                {provider().baseUrl}
              </Text>
            </View>
          </View>
          <View class="flex-row items-center gap-2">
            <Tooltip
              label={
                provider().enabled
                  ? t('web.common.enabled')
                  : t('web.common.disabled')
              }
            >
              <Switch
                label={
                  provider().enabled
                    ? t('web.providers.card.disableNamed', {
                        name: provider().name,
                      })
                    : t('web.providers.card.enableNamed', {
                        name: provider().name,
                      })
                }
                labelHidden
                checked={provider().enabled}
                disabled={props.work.busy(provider().id)}
                onChange={(on) => props.onSwitch(untracked(provider), on)}
              />
            </Tooltip>
            <If
              when={props.tests.busy(provider().id)}
              else={
                <Menu label={t('web.providers.card.menu')} items={entries()} />
              }
            >
              <View class="size-8 items-center justify-center">
                <Spinner size="sm" color="muted-foreground" />
              </View>
            </If>
          </View>
        </View>

        <View class="mt-3 gap-0.5">
          <If when={provider().models.length === 0}>
            <Text class="px-2.5 py-4 text-center text-body text-muted-foreground">
              {t('providers.model.empty')}
            </Text>
          </If>
          <Each of={provider().models} key={(model) => model.id}>
            {(model) => (
              <Movable
                kind={`model of ${untracked(provider).id}`}
                along="down"
                id={untracked(model).id}
                onPlace={(id, side) =>
                  props.onPlace(
                    untracked(provider).id,
                    id,
                    side,
                    untracked(model).id,
                  )
                }
              >
                <ModelRow {...props} model={model} />
              </Movable>
            )}
          </Each>
        </View>
        <AddModelLine {...props} />
      </View>
    </GroupCard>
  );
}

function ModelRow(
  props: Actions & { provider: () => Provider; model: () => ProviderModel },
) {
  const { model, provider } = props;
  const own = () => !model().inCatalog || model().chat?.differs === true;
  const faint = () => (model().enabled ? '' : 'opacity-55');
  return (
    <View class="group flex-row items-center gap-3 rounded-(--radius-sm) px-2.5 py-1.5 hover:bg-surface-hover">
      <Grip
        name={model().name}
        onMove={(by) =>
          props.onMove(untracked(provider).id, untracked(model).id, by)
        }
      />
      <View class="min-w-0 flex-1 flex-row items-center gap-3">
        <Text class={`text-body font-label text-foreground ${faint()}`}>
          {model().name}
        </Text>
        <Text class="min-w-0 shrink truncate font-mono text-caption text-muted-foreground">
          {model().modelId}
        </Text>
        {model().chat ? (
          <Text
            class={`rounded-(--radius-xs) bg-muted px-1.5 text-caption font-label text-muted-foreground ${faint()}`}
          >
            {tokensText(model().chat?.contextWindow ?? 0)}
          </Text>
        ) : null}
        {own() ? (
          <Tooltip
            label={
              model().inCatalog
                ? t('web.providers.model.customTooltip')
                : t('web.providers.model.notInCatalogTooltip')
            }
          >
            <Badge tone="accent" label={t('providers.model.custom')} />
          </Tooltip>
        ) : null}
      </View>
      <View
        class={`flex-row items-center gap-0.5 ${platform.desktop ? 'opacity-0 group-hover:opacity-100 focus-within:opacity-100' : ''}`}
      >
        <IconButton
          size="sm"
          icon={IconPencil}
          label={t('web.providers.model.editNamed', { name: model().name })}
          onPress={() =>
            props.onEditModel({
              provider: untracked(provider),
              model: untracked(model),
            })
          }
        />
        <RedIconButton
          icon={IconTrash}
          label={t('web.providers.model.removeNamed', { name: model().name })}
          disabled={props.work.busy(model().id)}
          onPress={() => props.onRemoveModel(untracked(model))}
        />
      </View>
      <Switch
        label={
          model().enabled
            ? t('web.providers.model.disableNamed', { name: model().name })
            : t('web.providers.model.enableNamed', { name: model().name })
        }
        labelHidden
        checked={model().enabled}
        disabled={props.work.busy(model().id)}
        onChange={(on) =>
          props.onSwitchModel(untracked(provider), untracked(model), on)
        }
      />
    </View>
  );
}

function AddModelLine(props: Actions & { provider: () => Provider }) {
  const { provider } = props;
  const open = signal(false);
  return (
    <View class="mt-2 flex-row items-center gap-2">
      <If
        when={open()}
        else={
          <Button
            size="sm"
            kind="subtle"
            icon={IconPlus}
            label={t('web.providers.model.add')}
            onPress={() => open.set(true)}
          />
        }
      >
        <View class="min-w-0 flex-1">
          <ModelSearch
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened to type here
            autoFocus
            requests={props.requests}
            scope={provider().catalogProviderId}
            kind={provider().canMakeImages ? null : 'chat'}
            fetchFrom={provider().hasApiKey ? provider().id : undefined}
            exclude={new Set(provider().models.map((model) => model.modelId))}
            onPick={(choice) => props.onPick(untracked(provider), choice)}
          />
        </View>
        <Button
          size="sm"
          kind="subtle"
          label={t('web.common.done')}
          onPress={() => open.set(false)}
        />
      </If>
    </View>
  );
}
