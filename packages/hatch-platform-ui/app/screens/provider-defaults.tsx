/** The models Apps use unless one has its own. */
import { untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { Card, Select, Stack, Toast, signal } from '@hatch/ui';
import type {
  AppDefault,
  AppDefaults,
  DefaultModel,
  ModelKind,
  ProviderRequests,
} from '../core/providers';
import { errorText, isCancelled } from './context';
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
  const save = async (kind: ModelKind, model: string | null) => {
    if (untracked(saving)) return;
    saving.set({ kind, model });
    try {
      await props.requests.setAppDefault(kind, model);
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
        ? t('providers.defaults.first', { model: nameOf(first) })
        : t('providers.defaults.none');
    };
    return (
      <Select
        label={label}
        options={optionsOf(now())}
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
    <ReadPart
      title={t('providers.defaults.title')}
      description={t('providers.defaults.description')}
      read={read}
      failedTitle={t('providers.defaults.loadFailed')}
    >
      {(defaults) => (
        <Card padding="md">
          <Stack gap="lg" align="stretch">
            {field('chat', t('providers.defaults.chat'), () => defaults().chat)}
            {field(
              'image',
              t('providers.defaults.image'),
              () => defaults().image,
            )}
          </Stack>
        </Card>
      )}
    </ReadPart>
  );
}
