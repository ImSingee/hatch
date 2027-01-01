/** What Hatch opens on, and how long an App left keeps running. */
import { View, cleanup, computed, effect, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Card,
  If,
  Menu,
  NumberField,
  Row,
  Select,
  Stack,
  Text,
  TextField,
  Toast,
} from '@hatch/ui';
import type { SelectOption } from '@hatch/ui';
import type { MessageMode } from '../core/account';
import {
  BACKGROUND_MINUTES,
  HOMEPAGE_PAGES,
  homepageKey,
} from '../core/own-account';
import type {
  AppRoute,
  HomepagePage,
  HomepageSettings,
  HomepageTarget,
} from '../core/own-account';
import { errorText } from './context';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';
import { Segments } from './desk/kit';
import { OnDesk } from './OnDesk';
import { ReadPart } from './ReadPart';
import { createRead } from './read';
import { SaveLine } from './SaveLine';
import { createSetting } from './setting';

function pageName(page: HomepagePage): string {
  switch (page) {
    case 'dashboard':
      return t('account.homepage.page.dashboard');
    case 'agent':
      return t('account.homepage.page.agent');
    case 'apps':
      return t('account.homepage.page.apps');
    case 'dashboards':
      return t('account.homepage.page.dashboards');
    case 'executions':
      return t('executions.title');
    case 'settings':
      return t('account.homepage.page.settings');
  }
}

type HomepageRead = HomepageSettings & {
  dashboards: readonly { id: string; name: string }[];
};
type Choice = SelectOption & { target: HomepageTarget };

function choicesOf(read: HomepageRead): Choice[] {
  const choice = (
    target: HomepageTarget,
    label: string,
    group: string,
  ): Choice => ({ value: homepageKey(target), label, group, target });
  const choices = [
    ...HOMEPAGE_PAGES.map((page) =>
      choice(
        { kind: 'page', page },
        pageName(page),
        t('account.homepage.pages'),
      ),
    ),
    ...read.dashboards.map(({ id, name }) =>
      choice(
        { kind: 'dashboard', dashboardId: id },
        name,
        t('account.homepage.page.dashboards'),
      ),
    ),
    ...read.apps.map(({ id, name }) =>
      choice(
        { kind: 'app', appId: id, entryHash: '' },
        name,
        t('account.homepage.page.apps'),
      ),
    ),
  ];
  // Saved, and deleted or without a page since.
  const saved = homepageKey(read.target);
  if (!choices.some((one) => one.value === saved))
    choices.push({
      ...choice(
        read.target,
        t('account.homepage.gone'),
        t('account.homepage.unavailable'),
      ),
      disabled: true,
    });
  return choices;
}

export function Homepage(props: { ctx: Ctx }) {
  const { instance } = props.ctx;
  const read = createRead<HomepageRead>(props.ctx, async (stop) => {
    const [settings, dashboards] = await Promise.all([
      instance.homepage(stop),
      instance.listDashboards(stop),
    ]);
    return { ...settings, dashboards };
  });
  const setting = createSetting<HomepageTarget>(props.ctx, {
    saved: () => read.value()?.target ?? null,
    async save(target) {
      const saved = await instance.setHomepage(
        target.kind === 'app'
          ? { ...target, entryHash: target.entryHash.trim() }
          : target,
      );
      const before = untracked(read.value);
      if (before) read.put({ ...before, ...saved });
    },
    failedTitle: () => t('account.homepage.failed'),
    same: (one, other) => JSON.stringify(one) === JSON.stringify(other),
  });
  const app = () => {
    const target = setting.value();
    return target?.kind === 'app' ? target : null;
  };

  /** The pages the picked App says it has: only a help to fill the field in,
   * so a failure leaves them out. */
  const routes = signal<AppRoute[]>([]);
  // The id alone: every key typed in the field makes another target.
  const appId = computed(() => app()?.appId ?? null);
  effect(() => {
    const id = appId();
    routes.set([]);
    if (!id) return;
    const controller = new AbortController();
    cleanup(() => controller.abort());
    instance.appRoutes(id, controller.signal).then(routes.set, () => undefined);
  });

  return (
    <ReadPart
      title={t('account.homepage.title')}
      description={t('account.homepage.description')}
      read={read}
      failedTitle={t('account.homepage.loadFailed')}
    >
      {(value) => {
        const choices = () => choicesOf(value());
        const key = () => {
          const target = setting.value();
          return target && homepageKey(target);
        };
        const gone = () =>
          choices().find((one) => one.value === key())?.disabled === true;
        return (
          <Stack gap="lg" align="stretch">
            <If when={!value().available}>
              <Card padding="sm">
                <Text size="sm" weight="strong">
                  {t('account.homepage.goneTitle')}
                </Text>
                <Text size="sm" tone="muted">
                  {t('account.homepage.goneDescription')}
                </Text>
              </Card>
            </If>
            <Select
              label={t('account.homepage.label')}
              options={choices()}
              searchable
              value={key()}
              onChange={(next) => {
                const chosen = choices().find((one) => one.value === next);
                if (chosen && next !== key()) setting.edit(chosen.target);
              }}
            />
            <If when={app() !== null && !gone()}>
              <Stack gap="sm" align="stretch">
                <TextField
                  label={t('account.homepage.entry')}
                  description={t('account.homepage.entryDescription')}
                  kind="code"
                  placeholder="/settings"
                  maxLength={512}
                  value={app()?.entryHash ?? ''}
                  onChange={(entryHash) => {
                    const target = untracked(app);
                    if (target) setting.edit({ ...target, entryHash });
                  }}
                  onSubmit={() => void setting.save()}
                />
                <If when={routes().length > 0}>
                  <Menu
                    label={t('account.homepage.routes')}
                    trigger="button"
                    items={routes().map((route) => ({
                      label: route.path,
                      note: route.description,
                      onSelect: () => {
                        const target = untracked(app);
                        if (target)
                          setting.edit({ ...target, entryHash: route.path });
                      },
                    }))}
                  />
                </If>
              </Stack>
            </If>
            <SaveLine
              setting={setting}
              label={t('account.homepage.save')}
              done={t('web.homepage.saved')}
              invalid={gone()}
            />
          </Stack>
        );
      }}
    </ReadPart>
  );
}

const { min, max } = BACKGROUND_MINUTES;

export function BackgroundApps(props: { ctx: Ctx }) {
  const { instance } = props.ctx;
  const desk = DeskModeContext();
  const read = createRead(props.ctx, (stop) =>
    instance.backgroundMinutes(stop),
  );
  const minutes = createSetting<number | null>(props.ctx, {
    saved: read.value,
    async save(value) {
      if (value !== null) read.put(await instance.setBackgroundMinutes(value));
    },
    failedTitle: () => t('account.background.failed'),
  });
  const invalid = () => {
    const value = minutes.value();
    return (
      value === null || !Number.isInteger(value) || value < min || value > max
    );
  };
  const save = async () => {
    await minutes.save();
    const error = untracked(minutes.failed);
    if (error) Toast.error(t('account.background.failed'), errorText(error));
    else Toast.success(t('web.settings.backgroundApps.saved'));
  };
  return (
    <ReadPart
      title={
        desk()
          ? t('web.settings.backgroundApps.title')
          : t('account.background.title')
      }
      description={
        desk()
          ? t('web.settings.backgroundApps.description')
          : t('account.background.description')
      }
      read={read}
      failedTitle={t('account.background.loadFailed')}
    >
      {() => (
        <OnDesk
          desk={() => (
            <Row gap="sm" align="start">
              <View style={{ width: 176 }}>
                <NumberField
                  label={t('web.settings.backgroundApps.title')}
                  labelHidden
                  unit={t('account.background.unit')}
                  value={minutes.value()}
                  onChange={minutes.edit}
                  error={
                    minutes.value() !== null && invalid()
                      ? t('account.background.range', { min, max })
                      : undefined
                  }
                />
              </View>
              <Button
                label={t('web.common.save')}
                loading={minutes.saving()}
                disabled={!minutes.changed() || invalid()}
                onPress={() => void save()}
              />
            </Row>
          )}
          else={() => (
            <Stack gap="lg" align="stretch">
              <NumberField
                label={t('account.background.label')}
                unit={t('account.background.unit')}
                value={minutes.value()}
                onChange={minutes.edit}
                error={
                  invalid()
                    ? t('account.background.range', { min, max })
                    : undefined
                }
              />
              <SaveLine
                setting={minutes}
                label={t('account.background.save')}
                invalid={invalid()}
              />
            </Stack>
          )}
        />
      )}
    </ReadPart>
  );
}

/** How a message sent while the Agent works is delivered. */
export function AgentMessages(props: { ctx: Ctx }) {
  const { instance } = props.ctx;
  const read = createRead(props.ctx, (stop) => instance.messageMode(stop));
  const saving = signal<MessageMode | null>(null);
  const pick = async (mode: MessageMode) => {
    if (untracked(saving) || mode === untracked(read.value)) return;
    saving.set(mode);
    try {
      read.put(await instance.setMessageMode(mode));
      Toast.success(t('web.settings.agentPreferences.saved'));
    } catch (error) {
      Toast.error(
        t('web.settings.agentPreferences.saveFailed'),
        errorText(error),
      );
    } finally {
      saving.set(null);
    }
  };
  return (
    <ReadPart
      title={t('web.settings.agentPreferences.title')}
      description={t('web.settings.agentPreferences.description')}
      read={read}
      failedTitle={t('web.settings.agentPreferences.loadFailed')}
    >
      {(value) => {
        const mode = () => saving() ?? value();
        return (
          <Stack gap="md" align="stretch">
            <Segments
              label={t('web.settings.agentPreferences.title')}
              value={mode()}
              onChange={(next) => void pick(next)}
              items={[
                {
                  id: 'steer',
                  label: t('web.settings.agentPreferences.steer'),
                },
                {
                  id: 'queue',
                  label: t('web.settings.agentPreferences.queue'),
                },
              ]}
            />
            <Text>
              {mode() === 'queue'
                ? t('web.settings.agentPreferences.queueDescription')
                : t('web.settings.agentPreferences.steerDescription')}
            </Text>
          </Stack>
        );
      }}
    </ReadPart>
  );
}
