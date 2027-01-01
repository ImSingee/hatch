/** The search for a model on a desk: a field, with what it finds in a list
 * under it. */
import { Text, View, untracked } from 'nsh';
import { Button as BaseButton, Combobox } from 'nsh/base';
import { t } from 'nsh/i18n';
import { Icon, IconPlus, IconRefresh, IconSearch, If } from '@hatch/ui';
import { Spinner } from '@hatch/ui/surfaces';
import { errorText } from '../context';
import type { ModelSearchProps, Search } from '../model-search';
import { tokensText } from '../provider-parts';

const CUSTOM = 'custom:';

export function ModelSearchField(props: {
  search: Search;
  of: ModelSearchProps;
}) {
  const { search } = props;
  const keyOf = (choice: { catalogRef: string | null; modelId: string }) =>
    choice.catalogRef ?? `own:${choice.modelId}`;
  const items = () => [
    ...search.choices().map((choice) => ({
      value: keyOf(choice),
      title: choice.name,
    })),
    ...(search.custom()
      ? [
          {
            value: CUSTOM,
            title: t('providers.search.addCustom', {
              id: search.custom() ?? '',
            }),
          },
        ]
      : []),
  ];
  const choiceOf = (value: string) =>
    search.choices().find((choice) => keyOf(choice) === value);
  return (
    <Combobox
      class="h-9 flex-row items-center gap-2 self-stretch rounded-(--radius-md) border border-control-border bg-card px-3 focus-within:border-primary"
      inputClass="flex-1 self-stretch text-body text-foreground placeholder:text-muted-foreground"
      accessibilityLabel={t('providers.search.label')}
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened to type here
      autoFocus={props.of.autoFocus}
      defaultOpen={untracked(() => props.of.autoFocus)}
      disabled={props.of.disabled}
      placeholder={
        props.of.catalogOnly
          ? t('providers.search.catalogPlaceholder')
          : t('providers.search.placeholder')
      }
      filterable={false}
      loading={search.searching()}
      items={items()}
      value={[]}
      query={search.query()}
      onQueryChange={(event) => search.query.set(event.query)}
      onChange={({ value: [value] }) => {
        if (value === CUSTOM) return search.pickCustom();
        const choice = value && untracked(() => choiceOf(value));
        if (choice) search.pick(choice);
      }}
      prefix={<Icon icon={IconSearch} tone="muted" />}
      suffix={
        <If when={search.searching()}>
          <Spinner size="sm" color="muted-foreground" />
        </If>
      }
      offset={6}
      popupClass="max-h-80 rounded-(--radius-lg) border border-hairline bg-popover p-1.5 shadow-dock"
      listClass="gap-0.5"
      itemClass="group min-h-8 flex-row items-center gap-3 rounded-(--radius-sm) px-2.5 py-1.5 focus:bg-surface-hover hover:bg-surface-hover"
      header={
        <If when={props.of.scope !== null || props.of.fetchFrom !== undefined}>
          <View class="mb-1 flex-row items-center justify-between gap-3 border-b border-hairline px-2 pb-1.5 pt-1">
            <Text class="text-caption text-muted-foreground">
              {search.countLine()}
            </Text>
            <If when={props.of.fetchFrom}>
              {(provider) => (
                <BaseButton
                  class="flex-row items-center gap-1 disabled:opacity-60"
                  disabled={search.fetching()}
                  onPress={() => void search.fetchList(provider())}
                >
                  <Icon icon={IconRefresh} size="sm" tone="accent" />
                  <Text class="text-caption font-label text-primary-strong">
                    {t('providers.search.fetch')}
                  </Text>
                </BaseButton>
              )}
            </If>
          </View>
        </If>
      }
      renderItem={(item) => {
        const choice = untracked(() => choiceOf(item.value));
        if (!choice)
          return (
            <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
              <Icon icon={IconPlus} size="sm" tone="accent" />
              <Text class="min-w-0 flex-1 truncate text-body font-label text-primary-strong">
                {item.title}
              </Text>
            </View>
          );
        const size = choice.limits.contextWindow;
        const from = choice.catalogRef && props.of.from?.(choice.catalogRef);
        return (
          <View class="min-w-0 flex-1 flex-row items-center justify-between gap-3">
            <View class="min-w-0 flex-1">
              <Text class="truncate text-body text-popover-foreground">
                {choice.name}
              </Text>
              <Text class="truncate font-mono text-caption text-muted-foreground">
                {from ? `${from} · ${choice.modelId}` : choice.modelId}
              </Text>
            </View>
            {size ? (
              <Text class="text-caption text-muted-foreground">
                {tokensText(size)}
              </Text>
            ) : null}
          </View>
        );
      }}
      empty={
        <Text class="px-2.5 py-3 text-center text-body text-muted-foreground">
          {search.failed()
            ? `${t('providers.search.failed')}. ${errorText(search.failed())}`
            : props.of.catalogOnly
              ? t('providers.search.catalogEmpty')
              : t('providers.search.empty')}
        </Text>
      }
    />
  );
}
