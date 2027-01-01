/** The models Apps use unless one has its own. */
import { View, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Card,
  Icon,
  IconSparkles,
  If,
  Select,
  Stack,
  Toast,
  signal,
} from '@hatch/ui';
import type {
  AppDefault,
  AppDefaults,
  DefaultModel,
  ModelKind,
  ProviderRequests,
} from '../core/providers';
import { errorText, isCancelled } from './context';
import { DeskModeContext } from './desk-mode';
import { GroupCard } from './desk/kit';
import { Words } from './desk/parts';
import { OnDesk } from './OnDesk';
import { ReadPart } from './ReadPart';
import type { Read } from './read';

/** Two providers can have a model of the same name. */
const nameOf = (model: DefaultModel) =>
  [model.name, model.providerName].filter((part) => part).join(' · ');

const option = (model: DefaultModel, disabled = false) => ({
  value: model.id,
  label: nameOf(model),
  group: model.providerName,
  disabled,
});

/** The models to choose from, and the chosen one when it is none of them: it
 * is off. */
function optionsOf({ chosen, model, options }: AppDefault) {
  const shown = options.map((one) => option(one));
  return chosen && model && !options.some((one) => one.id === model.id)
    ? [option(model, true), ...shown]
    : shown;
}

export function DefaultModels(props: {
  requests: ProviderRequests;
  read: Read<AppDefaults>;
}) {
  const { read } = props;
  /** What is being saved: the field shows it already. */
  const saving = signal<{ kind: ModelKind; model: string | null } | null>(null);
  const windows = DeskModeContext();
  const save = async (kind: ModelKind, model: string | null) => {
    if (untracked(saving)) return;
    saving.set({ kind, model });
    try {
      await props.requests.setAppDefault(kind, model);
      if (untracked(windows)) Toast.success(t('web.settings.appAi.saved'));
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('providers.defaults.failed'), errorText(error));
    } finally {
      await read.follow();
      saving.set(null);
    }
  };
  const field = (kind: ModelKind, label: string, now: () => AppDefault) => {
    const pending = () => {
      const job = saving();
      return job?.kind === kind ? job : null;
    };
    const value = () => {
      const job = pending();
      if (job) return job.model;
      return now().chosen ? (now().model?.id ?? null) : null;
    };
    const unset = () => {
      const { chosen, model, options } = now();
      const first = chosen ? options[0] : model;
      return first
        ? t('providers.defaults.first', { model: first.name })
        : t('providers.defaults.none');
    };
    return (
      <Select
        label={label}
        options={optionsOf(now()).map((one) =>
          windows() ? { ...one, group: undefined } : one,
        )}
        value={value()}
        placeholder={unset()}
        searchable
        clearable
        disabled={
          saving() !== null || (optionsOf(now()).length === 0 && !now().chosen)
        }
        error={
          now().unavailable && !pending()
            ? t('providers.defaults.unavailable')
            : undefined
        }
        onChange={(model) => void save(kind, model)}
      />
    );
  };
  return (
    <OnDesk
      desk={() => (
        <If when={read.value()}>
          {(defaults) => (
            <GroupCard padded>
              <View class="gap-3">
                <View class="flex-row items-center gap-2">
                  <Icon icon={IconSparkles} />
                  <Words strong>{t('providers.defaults.title')}</Words>
                </View>
                <Words size="sm" tone="muted">
                  {t('providers.defaults.description')}
                </Words>
                <View
                  class="grid gap-4 self-stretch"
                  style={{
                    gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                  }}
                >
                  {field(
                    'chat',
                    t('providers.defaults.chat'),
                    () => defaults().chat,
                  )}
                  {field(
                    'image',
                    t('providers.defaults.image'),
                    () => defaults().image,
                  )}
                </View>
              </View>
            </GroupCard>
          )}
        </If>
      )}
      else={() => (
        <ReadPart
          title={t('providers.defaults.title')}
          description={t('providers.defaults.description')}
          read={read}
          failedTitle={t('providers.defaults.loadFailed')}
        >
          {(defaults) => (
            <Card padding="md">
              <Stack gap="lg" align="stretch">
                {field(
                  'chat',
                  t('providers.defaults.chat'),
                  () => defaults().chat,
                )}
                {field(
                  'image',
                  t('providers.defaults.image'),
                  () => defaults().image,
                )}
              </Stack>
            </Card>
          )}
        </ReadPart>
      )}
    />
  );
}
