/**
 * Finds a model in the catalog, and, once asked, in a provider's own list. An
 * id that neither has can be added as it is typed. What was picked is shown by
 * whoever asked, not here.
 */
import { cleanup, computed, effect, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  IconPlus,
  IconRefresh,
  IconSearch,
  If,
  List,
  ListItem,
  Row,
  Stack,
  Text,
  TextField,
  Toast,
  signal,
} from '@hatch/ui';
import { isCancelled } from '../core/errors';
import { MAX_MODEL_ID } from '../core/providers';
import type {
  ModelChoice,
  ModelKind,
  ProviderRequests,
} from '../core/providers';
import { errorText } from './context';
import { DeskModeContext } from './desk-mode';
import { ModelSearchField } from './desk/ModelSearchField';
import { OnDesk } from './OnDesk';
import { providerErrorText, tokensText } from './provider-parts';

/** What the catalog is asked for at once. */
const FOUND = 50;
/** Rows at once: a provider can list thousands. */
const SHOWN = 100;
const TYPING_MS = 150;

const customModel = (modelId: string): ModelChoice => ({
  modelId,
  name: modelId,
  kind: 'chat',
  catalogRef: null,
  limits: {},
});

/** The id and the size of a model, under its name. */
export const choiceLine = (choice: ModelChoice): string =>
  [
    choice.modelId !== choice.name && choice.modelId,
    choice.kind === 'image' && t('providers.model.image'),
    choice.limits.contextWindow && tokensText(choice.limits.contextWindow),
  ]
    .filter((part) => part)
    .join(' · ');

const fetchedText = (count: number) =>
  count === 1
    ? t('providers.search.fetched.one')
    : t('providers.search.fetched.other', { count });

export type ModelSearchProps = {
  requests: ProviderRequests;
  /** Only this provider's part of the catalog; `null`: all of it. */
  scope: string | null;
  /** Only models of this kind; `null`: both. */
  kind: ModelKind | null;
  /** The provider to fetch the list of: one that is there and has a key. */
  fetchFrom?: string;
  /** Ids that are there already. */
  exclude?: ReadonlySet<string>;
  /** Only what the catalog has. */
  catalogOnly?: boolean;
  /** Whose entry it is, said on its row: with `catalogOnly` one model can be
   * there several times. */
  from?: (catalogRef: string) => string;
  /** Lists nothing before something is typed. */
  quiet?: boolean;
  autoFocus?: boolean;
  /** Its form is being sent: nothing more can be picked. */
  disabled?: boolean;
  description?: string;
  onPick: (choice: ModelChoice) => void;
};

function createSearch(props: ModelSearchProps) {
  const query = signal('');
  const found = signal<{ models: ModelChoice[]; total: number } | null>(null);
  const failed = signal<unknown>(null);
  const searching = signal(false);
  const again = signal(0);
  const typed = () => query().trim();
  const windows = DeskModeContext();
  const asleep = () => props.quiet === true && !windows() && typed() === '';
  effect(() => {
    again();
    const text = typed();
    const { kind, scope } = props;
    if (asleep()) {
      found.set(null);
      failed.set(null);
      searching.set(false);
      return;
    }
    const controller = new AbortController();
    searching.set(true);
    const timer = setTimeout(
      () =>
        void props.requests
          .searchCatalog(scope, kind, text, FOUND, controller.signal)
          .then(
            (answer) => {
              if (controller.signal.aborted) return;
              found.set(answer);
              failed.set(null);
              searching.set(false);
            },
            (error: unknown) => {
              if (controller.signal.aborted || isCancelled(error)) return;
              failed.set(error);
              searching.set(false);
            },
          ),
      text ? TYPING_MS : 0,
    );
    cleanup(() => {
      clearTimeout(timer);
      controller.abort();
    });
  });

  const fetched = signal<ModelChoice[] | null>(null);
  const fetching = signal(false);
  const fetchFailed = signal<unknown>(null);
  const left = new AbortController();
  cleanup(() => left.abort());
  const fetchList = async (provider: string) => {
    if (untracked(fetching)) return;
    fetching.set(true);
    fetchFailed.set(null);
    try {
      const list = await props.requests.remoteModels(provider, left.signal);
      fetched.set(list);
      if (untracked(windows)) Toast.success(fetchedText(list.length));
    } catch (error) {
      if (isCancelled(error)) return;
      fetchFailed.set(error);
      if (untracked(windows))
        Toast.error(
          t('providers.search.fetchFailed'),
          providerErrorText(error),
        );
    } finally {
      fetching.set(false);
    }
  };

  const matches = computed((): ModelChoice[] => {
    if (asleep()) return [];
    const words = typed().toLowerCase().split(/\s+/);
    const seen = new Set(props.exclude);
    const fromProvider = (fetched() ?? []).filter((choice) => {
      const said = `${choice.modelId} ${choice.name}`.toLowerCase();
      return words.every((word) => said.includes(word));
    });
    // What the provider has goes first, with what the catalog says of it.
    const known = found()?.models ?? [];
    const listed = fromProvider.map(
      (choice) => known.find((one) => one.modelId === choice.modelId) ?? choice,
    );
    return [...listed, ...known].filter((choice) => {
      // Another provider's entry of the same id is still another entry.
      const key = props.catalogOnly
        ? (choice.catalogRef ?? '')
        : choice.modelId;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });
  const choices = computed(() => matches().slice(0, SHOWN));
  /** The id typed, when nothing there is called that. */
  const custom = () => {
    const id = typed();
    return id &&
      !props.catalogOnly &&
      !props.exclude?.has(id) &&
      !matches().some((choice) => choice.modelId === id)
      ? id
      : null;
  };
  const pick = (choice: ModelChoice) => {
    query.set('');
    props.onPick(choice);
  };
  const submit = () => {
    if (untracked(() => props.disabled)) return;
    const id = untracked(typed);
    const named = untracked(matches).find((choice) => choice.modelId === id);
    const own = untracked(custom);
    if (named) pick(named);
    else if (own) pick(customModel(own));
  };
  const countLine = () => {
    const now = found();
    return now && !searching()
      ? t('providers.search.count', {
          shown: now.models.length,
          total: now.total,
        })
      : t('providers.search.searching');
  };

  return {
    asleep,
    again: () => again.set(untracked(again) + 1),
    choices,
    countLine,
    custom,
    failed,
    fetchFailed,
    fetched,
    fetching,
    fetchList,
    matches,
    pick,
    pickCustom: () => {
      const id = untracked(custom);
      if (id) pick(customModel(id));
    },
    query,
    searching,
    submit,
  };
}

/** What a search finds, and how it is asked. */
export type Search = ReturnType<typeof createSearch>;

export function ModelSearch(props: ModelSearchProps) {
  const search = createSearch(props);
  return (
    <OnDesk
      desk={() => <ModelSearchField search={search} of={props} />}
      else={() => <ModelSearchList search={search} of={props} />}
    />
  );
}

/** The field, and everything it finds on the page under it. */
function ModelSearchList({
  of: props,
  search,
}: {
  search: Search;
  of: ModelSearchProps;
}) {
  const {
    asleep,
    again,
    choices,
    countLine,
    custom,
    failed,
    fetchFailed,
    fetched,
    fetching,
    fetchList,
    matches,
    pick,
    query,
    searching,
    submit,
  } = search;
  return (
    <Stack gap="sm" align="stretch">
      <TextField
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened to type here
        autoFocus={props.autoFocus}
        label={t('providers.search.label')}
        description={props.description}
        placeholder={
          props.catalogOnly
            ? t('providers.search.catalogPlaceholder')
            : t('providers.search.placeholder')
        }
        kind="code"
        icon={IconSearch}
        maxLength={MAX_MODEL_ID}
        value={query()}
        onChange={query.set}
        onSubmit={submit}
      />
      <If when={!asleep() || props.fetchFrom !== undefined}>
        <Row gap="sm" justify="between" wrap>
          <If when={!asleep() && !failed()}>
            <Text size="sm" tone="muted">
              {countLine()}
            </Text>
          </If>
          <If when={props.fetchFrom}>
            {(provider) => (
              <Button
                size="sm"
                icon={IconRefresh}
                label={t('providers.search.fetch')}
                loading={fetching()}
                onPress={() => void fetchList(provider())}
              />
            )}
          </If>
        </Row>
      </If>
      <If when={fetched()}>
        {(models) => (
          <Text size="sm" tone="muted">
            {fetchedText(models().length)}
          </Text>
        )}
      </If>
      <If when={fetchFailed()}>
        {(error) => (
          <Text size="sm" tone="danger">
            {`${t('providers.search.fetchFailed')}. ${providerErrorText(error())}`}
          </Text>
        )}
      </If>
      <If when={!asleep() && failed()}>
        {(error) => (
          <Row gap="sm" justify="between" wrap>
            <Text size="sm" tone="danger">
              {`${t('providers.search.failed')}. ${errorText(error())}`}
            </Text>
            <Button size="sm" label={t('app.retry')} onPress={again} />
          </Row>
        )}
      </If>
      <If when={custom()}>
        {(id) => (
          <Button
            icon={IconPlus}
            label={t('providers.search.addCustom', { id: id() })}
            disabled={props.disabled}
            onPress={() => pick(customModel(id()))}
          />
        )}
      </If>
      <If when={choices().length > 0}>
        <List
          items={choices()}
          getKey={(choice) => choice.catalogRef ?? `own:${choice.modelId}`}
          renderItem={(choice) => (
            <ListItem
              title={choice().name}
              description={[
                choice().catalogRef &&
                  props.from?.(choice().catalogRef as string),
                choiceLine(choice()),
              ]
                .filter((part) => part)
                .join(' · ')}
              wrap
              chevron={false}
              disabled={props.disabled}
              onPress={() => pick(choice())}
            />
          )}
        />
      </If>
      <If when={matches().length > SHOWN}>
        <Text size="sm" tone="muted">
          {t('providers.search.more', {
            shown: SHOWN,
            total: matches().length,
          })}
        </Text>
      </If>
      <If
        when={
          !asleep() &&
          !searching() &&
          !failed() &&
          choices().length === 0 &&
          !custom()
        }
      >
        <Text size="sm" tone="muted">
          {props.catalogOnly
            ? t('providers.search.catalogEmpty')
            : t('providers.search.empty')}
        </Text>
      </If>
    </Stack>
  );
}
