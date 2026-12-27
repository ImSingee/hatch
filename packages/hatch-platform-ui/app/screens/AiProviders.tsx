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
import type { Provider, ProviderModel } from '../core/providers';
import { errorText, isCancelled } from './context';
import type { Ctx } from './context';
import { AddModel, EditModel } from './model-form';
import type { EditedModel } from './model-form';
import { ModelCatalog } from './provider-catalog';
import { DefaultModels } from './provider-defaults';
import { AddProvider, EditProvider } from './provider-form';
import { apiTypeName, tokensText } from './provider-parts';
import { createRead } from './read';
import { ReadPage } from './ReadPage';
import { createRowWork } from './work';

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

export function AiProviders(props: { ctx: Ctx }) {
  const { ctx } = props;
  const requests = providerRequests(ctx.instance);
  const read = createRead(ctx, (stop) => requests.list(stop));
  const defaults = createRead(ctx, (stop) => requests.appDefaults(stop));
  const catalog = createRead(ctx, (stop) => requests.catalogStatus(stop));
  const presets = createRead(ctx, (stop) => requests.presets(stop));
  const work = createRowWork();
  const tests = createRowWork();
  const adding = signal(false);
  const editing = signal<Provider | null>(null);
  const addingTo = signal<Provider | null>(null);
  const editingModel = signal<EditedModel | null>(null);

  /** What the instance has now, here and where a model is chosen. */
  const changed = () => {
    // The next chat reads it again when this does not answer.
    ctx.models.load().catch(() => undefined);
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

  /** One order for each list, the providers' (`''`) and each one's models:
   * moves while one is sent go out together after it. */
  const orders = new Map<
    string,
    { ids: string[]; send: () => Promise<void> }
  >();
  const order = (list: string, ids: string[]) => {
    let one = orders.get(list);
    if (!one) {
      const made = {
        ids,
        send: oneAtATime(async () => {
          try {
            if (list) await requests.orderModels(list, made.ids);
            else await requests.order(made.ids);
          } catch (error) {
            if (!isCancelled(error))
              Toast.error(t('providers.orderFailed'), errorText(error));
          }
        }),
      };
      orders.set(list, made);
      one = made;
    }
    one.ids = ids;
    void write(one.send);
  };
  const moveProvider = (id: string, by: -1 | 1) => {
    put((all) => moved(all, id, by));
    order(
      '',
      (untracked(read.value) ?? []).map((one) => one.id),
    );
  };
  const moveModel = (provider: string, id: string, by: -1 | 1) => {
    const one = now(provider);
    if (!one) return;
    const models = moved(one.models, id, by);
    patch(provider, { models });
    order(
      provider,
      models.map((model) => model.id),
    );
  };

  const setOn = (provider: Provider, enabled: boolean) =>
    void work.run(
      provider.id,
      t('providers.changeFailed', { name: provider.name }),
      () =>
        write(() => {
          patch(provider.id, { enabled });
          return requests.update(provider.id, { enabled });
        }),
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
        write(() => {
          patch(provider.id, {
            models: (now(provider.id)?.models ?? []).map((one) =>
              one.id === model.id ? { ...one, enabled } : one,
            ),
          });
          return requests.updateModel(model.id, { enabled });
        }),
    );
  const remove = async (
    one: { id: string; name: string },
    texts: { description: string; done: string },
    job: () => Promise<void>,
  ) => {
    if (
      !(await AlertDialog.confirm({
        title: t('providers.removeTitle', { name: one.name }),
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
            t('providers.testRefused', { name: provider.name }),
            error ?? t('providers.noDetails'),
          );
      },
    );

  const moves = (
    index: number,
    length: number,
    move: (by: -1 | 1) => void,
  ): MenuEntry[] => [
    {
      icon: IconArrowUp,
      label: t('providers.moveUp'),
      disabled: index === 0,
      onSelect: () => move(-1),
    },
    {
      icon: IconArrowDown,
      label: t('providers.moveDown'),
      disabled: index >= length - 1,
      onSelect: () => move(1),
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
    ...moves(index, length, (by) => moveProvider(provider.id, by)),
    {
      icon: IconTrash,
      label: t('providers.remove'),
      destructive: true,
      onSelect: () =>
        void remove(
          provider,
          {
            description: t('providers.removeDescription'),
            done: t('providers.removed'),
          },
          () => requests.remove(provider.id),
        ),
    },
  ];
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
      moveModel(provider.id, model.id, by),
    ),
    {
      icon: IconTrash,
      label: t('providers.model.removeOne'),
      destructive: true,
      onSelect: () =>
        void remove(
          model,
          {
            description: t('providers.model.removeDescription'),
            done: t('providers.model.removed'),
          },
          () => requests.removeModel(model.id),
        ),
    },
  ];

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
                  label={t('providers.enable', { name: model().name })}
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
            label={t('providers.enable', { name: provider().name })}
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
              requests={requests}
              read={catalog}
              onChanged={() => void changed()}
            />
          </Stack>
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
        onPick={(provider, choice) =>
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
              Toast.success(t('providers.model.added', { name: choice.name }));
            },
          )
        }
      />
      <EditModel
        requests={requests}
        edited={editingModel()}
        onClose={() => editingModel.set(null)}
        onSaved={() => void changed()}
      />
    </>
  );
}
