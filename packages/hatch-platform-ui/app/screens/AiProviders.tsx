/**
 * Settings, AI providers: the services the instance's models come from, their
 * models, the models Apps use by default and the catalog that describes them
 * all. Everyone on the instance shares them. The web's page of the same
 * address.
 */
import { untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Badge,
  Button,
  Each,
  EmptyState,
  IconButton,
  IconArrowDown,
  IconArrowUp,
  IconPencil,
  IconPlus,
  IconRobot,
  IconTrash,
  IconActivity,
  If,
  List,
  ListItem,
  Menu,
  Row,
  Section,
  Stack,
  Switch,
  Toast,
  signal,
} from '@hatch/ui';
import type { MenuEntry } from '@hatch/ui';
import { oneAtATime } from '../core/promises';
import { kindFor, moved, providerRequests } from '../core/providers';
import type { ModelChoice, Provider, ProviderModel } from '../core/providers';
import { errorText, isCancelled } from './context';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';
import { ProvidersBody } from './desk/ProvidersBody';
import { AddModel, EditModel } from './model-form';
import type { EditedModel } from './model-form';
import type { Side } from './Movable';
import { OnDesk } from './OnDesk';
import { ModelCatalog } from './provider-catalog';
import { DefaultModels } from './provider-defaults';
import { AddProvider, EditProvider } from './provider-form';
import { apiTypeName, tokensText } from './provider-parts';
import { createRead } from './read';
import { ReadPage } from './ReadPage';
import { createRowWork } from './work';

/** A text of the web without its marks, where nothing can show them. */
const plain = (text: string) => text.replaceAll(/<\/?\w+>/g, '');

/** Under a model's name: its id, its size, and whether it has values of its
 * own. */
const modelLine = (model: ProviderModel) =>
  [
    model.modelId !== model.name && model.modelId,
    model.kind === 'image' && t('providers.model.image'),
    model.chat &&
      model.chat.contextWindow > 0 &&
      tokensText(model.chat.contextWindow),
    (!model.inCatalog || model.chat?.differs) && t('providers.model.custom'),
  ]
    .filter((part) => part)
    .join(' · ');

/** `list` in the order of `ids`; what they do not name stays last. */
const inOrder = <T extends { id: string }>(
  list: readonly T[],
  ids: readonly string[],
): T[] => {
  const place = ({ id }: T) => {
    const index = ids.indexOf(id);
    return index < 0 ? ids.length : index;
  };
  return [...list].sort((one, other) => place(one) - place(other));
};
const idsOf = (list: readonly { id: string }[]) => list.map((one) => one.id);

export function AiProviders(props: { ctx: Ctx }) {
  const { ctx } = props;
  const requests = providerRequests(ctx.instance);
  const read = createRead(ctx, (stop) => requests.list(stop));
  const defaults = createRead(ctx, (stop) => requests.appDefaults(stop));
  const catalog = createRead(ctx, (stop) => requests.catalogStatus(stop));
  const presets = createRead(ctx, (stop) => requests.presets(stop));
  const work = createRowWork();
  const tests = createRowWork();
  const windows = DeskModeContext();
  const adding = signal(false);
  const editing = signal<Provider | null>(null);
  const addingTo = signal<Provider | null>(null);
  const editingModel = signal<EditedModel | null>(null);

  /** Never older than the call: a load that is out may have been answered
   * before the change. */
  const reloadModels = oneAtATime(() => ctx.models.load());
  /** What the instance has now, here and where a model is chosen. */
  const changed = () => {
    // The next chat reads it again when this does not answer.
    reloadModels().catch(() => undefined);
    void defaults.follow();
    return read.follow();
  };
  /** The changes out at the moment. */
  const out = new Set<symbol>();
  /** Runs one, and reads again after the last of those that overlap: a read in
   * between would show the others undone. */
  const write = async (job: () => Promise<void>) => {
    const change = Symbol();
    out.add(change);
    try {
      await job();
    } finally {
      out.delete(change);
      if (out.size === 0) await changed();
    }
  };
  const put = (change: (providers: readonly Provider[]) => Provider[]) =>
    read.put(change(untracked(read.value) ?? []));
  const patch = (id: string, part: Partial<Provider>) =>
    put((all) => all.map((one) => (one.id === id ? { ...one, ...part } : one)));
  const now = (id: string) =>
    (untracked(read.value) ?? []).find((one) => one.id === id);

  /** Shows a list in this order: the providers (`''`), or the models of one. */
  const arrange = (list: string, ids: readonly string[]) =>
    list
      ? patch(list, { models: inOrder(now(list)?.models ?? [], ids) })
      : put((all) => inOrder(all, ids));
  /** One order for each list while it is sent: moves meanwhile go out together
   * after it. `kept`: the last one the instance has. */
  const orders = new Map<
    string,
    { ids: string[]; kept: string[]; send: () => Promise<void> }
  >();
  const reorder = (
    list: string,
    to: (all: readonly { id: string }[]) => readonly { id: string }[],
  ) => {
    const all: readonly { id: string }[] | null | undefined = list
      ? now(list)?.models
      : untracked(read.value);
    if (!all) return;
    const ids = idsOf(to(all));
    let one = orders.get(list);
    if (!one) {
      const made = {
        ids,
        kept: idsOf(all),
        send: oneAtATime(async () => {
          const sent = made.ids;
          try {
            if (list) await requests.orderModels(list, sent);
            else await requests.order(sent);
            made.kept = sent;
          } catch (error) {
            // A newer move goes out next, with all of them.
            if (made.ids === sent) arrange(list, made.kept);
            if (!isCancelled(error))
              Toast.error(t('providers.orderFailed'), errorText(error));
          }
          if (made.ids === sent) orders.delete(list);
        }),
      };
      orders.set(list, made);
      one = made;
    }
    one.ids = ids;
    arrange(list, ids);
    void write(one.send);
  };
  const move = (list: string, id: string, by: -1 | 1) =>
    reorder(list, (all) => moved(all, id, by));
  const place = (list: string, id: string, side: Side, other: string) =>
    reorder(list, (all) => {
      const one = all.find((entry) => entry.id === id);
      const rest = all.filter((entry) => entry.id !== id);
      const at = rest.findIndex((entry) => entry.id === other);
      return one && at >= 0
        ? rest.toSpliced(side === 'before' ? at : at + 1, 0, one)
        : all;
    });

  /** Shows a switch as set, and as it was once the instance refuses: the read
   * that follows may fail too. */
  const flip = async (
    enabled: boolean,
    show: (enabled: boolean) => void,
    send: () => Promise<void>,
  ) => {
    show(enabled);
    try {
      await send();
    } catch (error) {
      show(!enabled);
      throw error;
    }
  };

  const setOn = (provider: Provider, enabled: boolean) =>
    void work.run(
      provider.id,
      t('providers.changeFailed', { name: provider.name }),
      () =>
        write(() =>
          flip(
            enabled,
            (on) => patch(provider.id, { enabled: on }),
            () => requests.update(provider.id, { enabled }),
          ),
        ),
    );
  const setModelOn = (
    provider: Provider,
    model: ProviderModel,
    enabled: boolean,
  ) =>
    void work.run(
      model.id,
      t('providers.changeFailed', { name: model.name }),
      () =>
        write(() =>
          flip(
            enabled,
            (on) =>
              patch(provider.id, {
                models: (now(provider.id)?.models ?? []).map((one) =>
                  one.id === model.id ? { ...one, enabled: on } : one,
                ),
              }),
            () => requests.updateModel(model.id, { enabled }),
          ),
        ),
    );
  const remove = async (
    one: { id: string; name: string },
    texts: { title: string; description: string; done: string },
    job: () => Promise<void>,
  ) => {
    if (
      !(await AlertDialog.confirm({
        title: texts.title,
        description: texts.description,
        confirmLabel: t('providers.removeConfirm'),
        destructive: true,
      }))
    )
      return;
    await work.run(
      one.id,
      t('providers.removeFailed', { name: one.name }),
      async () => {
        await write(job);
        Toast.success(texts.done);
      },
    );
  };
  const test = (provider: Provider) =>
    void tests.run(
      provider.id,
      t('providers.testFailed', { name: provider.name }),
      async () => {
        const { error, milliseconds, ok } = await requests.test(provider.id);
        if (ok)
          Toast.success(
            t('providers.testOk', {
              name: provider.name,
              seconds: (milliseconds / 1000).toFixed(1),
            }),
          );
        else
          Toast.error(
            t('web.providers.test.failed', {
              name: provider.name,
              error: error ?? t('providers.noDetails'),
            }),
          );
      },
    );

  const addModel = (provider: Provider, choice: ModelChoice) =>
    void work.run(
      `${provider.id}/${choice.modelId}`,
      t('providers.model.addFailed', { name: choice.name }),
      async () => {
        await write(() =>
          requests.addModel(
            provider.id,
            choice,
            kindFor(choice, provider.canMakeImages),
          ),
        );
        // A desk shows it right above the search.
        if (!untracked(windows))
          Toast.success(t('providers.model.added', { name: choice.name }));
      },
    );
  const catalogChanged = () => {
    void presets.follow();
    void changed();
  };

  const moves = (
    index: number,
    length: number,
    by: (places: -1 | 1) => void,
  ): MenuEntry[] => [
    {
      icon: IconArrowUp,
      label: t('providers.moveUp'),
      disabled: index === 0,
      onSelect: () => by(-1),
    },
    {
      icon: IconArrowDown,
      label: t('providers.moveDown'),
      disabled: index >= length - 1,
      onSelect: () => by(1),
    },
  ];
  const providerMenu = (
    provider: Provider,
    index: number,
    length: number,
  ): MenuEntry[] => [
    {
      icon: IconPencil,
      label: t('providers.edit'),
      onSelect: () => editing.set(provider),
    },
    {
      icon: IconActivity,
      label: t('providers.test'),
      disabled: !provider.hasApiKey || tests.busy(provider.id),
      onSelect: () => test(provider),
    },
    ...moves(index, length, (by) => move('', provider.id, by)),
    {
      icon: IconTrash,
      label: t('providers.remove'),
      destructive: true,
      onSelect: () => removeProvider(provider),
    },
  ];
  const removeProvider = (provider: Provider) =>
    void remove(
      provider,
      {
        title: t('providers.remove'),
        description: plain(
          t('web.providers.removeProviderBody', { name: provider.name }),
        ),
        done: t('providers.removed'),
      },
      () => requests.remove(provider.id),
    );
  const modelMenu = (
    provider: Provider,
    model: ProviderModel,
    index: number,
  ): MenuEntry[] => [
    {
      icon: IconPencil,
      label: t('providers.model.edit'),
      onSelect: () => editingModel.set({ provider, model }),
    },
    ...moves(index, provider.models.length, (by) =>
      move(provider.id, model.id, by),
    ),
    {
      icon: IconTrash,
      label: t('providers.model.removeOne'),
      destructive: true,
      onSelect: () => removeModel(model),
    },
  ];

  const removeModel = (model: ProviderModel) =>
    void remove(
      model,
      {
        title: t('providers.model.removeOne'),
        description: plain(
          t('web.providers.model.removeBody', { name: model.name }),
        ),
        done: t('providers.model.removed'),
      },
      () => requests.removeModel(model.id),
    );

  const models = (provider: () => Provider) => (
    <List
      items={provider().models}
      getKey={(model) => model.id}
      empty={t('providers.model.empty')}
      renderItem={(model) => {
        const index = () =>
          provider().models.findIndex((one) => one.id === model().id);
        const menu = () => modelMenu(provider(), model(), index());
        return (
          <ListItem
            title={model().name}
            description={modelLine(model())}
            wrap
            chevron={false}
            disabled={work.busy(model().id)}
            menu={menu()}
            control={
              <Row gap="xs" align="center">
                <Switch
                  label={t('providers.use', { name: model().name })}
                  labelHidden
                  checked={model().enabled}
                  disabled={work.busy(model().id)}
                  onChange={(on) => setModelOn(provider(), model(), on)}
                />
                <Menu
                  label={t('providers.menu', { name: model().name })}
                  items={menu()}
                />
              </Row>
            }
            onPress={() =>
              editingModel.set({ provider: provider(), model: model() })
            }
          />
        );
      }}
    />
  );
  const section = (
    provider: () => Provider,
    index: () => number,
    length: () => number,
  ) => (
    <Section
      title={provider().name}
      description={`${apiTypeName(provider().apiType)} · ${provider().baseUrl}`}
      actions={
        <Row gap="xs" align="center" wrap>
          {tests.busy(provider().id) ? (
            <Badge label={t('providers.testing')} />
          ) : null}
          {provider().hasApiKey ? null : (
            <Badge label={t('providers.noApiKey')} tone="warning" />
          )}
          {provider().enabled ? null : <Badge label={t('providers.off')} />}
          <Switch
            label={t('providers.use', { name: provider().name })}
            labelHidden
            checked={provider().enabled}
            disabled={work.busy(provider().id)}
            onChange={(on) => setOn(provider(), on)}
          />
          <IconButton
            icon={IconPlus}
            label={t('providers.model.addTo', { name: provider().name })}
            onPress={() => addingTo.set(provider())}
          />
          <Menu
            label={t('providers.menu', { name: provider().name })}
            items={providerMenu(provider(), index(), length())}
          />
        </Row>
      }
    >
      {models(provider)}
    </Section>
  );

  return (
    <>
      <ReadPage
        title={t('providers.title')}
        description={t('providers.description')}
        read={{
          ...read,
          refresh: async () => {
            await Promise.all([
              read.refresh(),
              defaults.refresh(),
              catalog.refresh(),
              presets.refresh(),
            ]);
          },
        }}
        actions={
          <Button
            kind="primary"
            icon={IconPlus}
            label={t('providers.add')}
            onPress={() => adding.set(true)}
          />
        }
        failedTitle={t('providers.loadFailed')}
      >
        {(providers) => (
          <OnDesk
            desk={() => (
              <ProvidersBody
                ctx={ctx}
                requests={requests}
                providers={providers}
                catalog={catalog}
                defaults={defaults}
                work={work}
                tests={tests}
                onCatalogChanged={catalogChanged}
                onAdd={() => adding.set(true)}
                onEdit={editing.set}
                onTest={test}
                onRemove={removeProvider}
                onSwitch={setOn}
                onEditModel={editingModel.set}
                onRemoveModel={removeModel}
                onSwitchModel={setModelOn}
                onPick={addModel}
                onMove={move}
                onPlace={place}
              />
            )}
            else={() => (
              <Stack gap="xl" align="stretch">
                <If
                  when={providers().length > 0}
                  else={
                    <EmptyState
                      icon={IconRobot}
                      title={t('providers.emptyTitle')}
                      description={t('providers.emptyDescription')}
                    />
                  }
                >
                  <Stack gap="xl" align="stretch">
                    <Each of={providers()} key={(provider) => provider.id}>
                      {(provider, index) =>
                        section(provider, index, () => providers().length)
                      }
                    </Each>
                    <DefaultModels requests={requests} read={defaults} />
                  </Stack>
                </If>
                <ModelCatalog
                  ctx={ctx}
                  requests={requests}
                  read={catalog}
                  onChanged={catalogChanged}
                />
              </Stack>
            )}
          />
        )}
      </ReadPage>
      <AddProvider
        ctx={ctx}
        requests={requests}
        presets={presets}
        open={adding()}
        onClose={() => adding.set(false)}
        onSaved={() => void changed()}
      />
      <EditProvider
        requests={requests}
        presets={presets}
        provider={editing()}
        onClose={() => editing.set(null)}
        onSaved={() => void changed()}
      />
      <AddModel
        requests={requests}
        to={addingTo()}
        provider={read.value()?.find((one) => one.id === addingTo()?.id)}
        onClose={() => addingTo.set(null)}
        onPick={addModel}
      />
      <EditModel
        requests={requests}
        presets={presets}
        edited={editingModel()}
        onClose={() => editingModel.set(null)}
        onSaved={() => void changed()}
      />
    </>
  );
}
