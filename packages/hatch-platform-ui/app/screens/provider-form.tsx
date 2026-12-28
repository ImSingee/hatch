/** Adds a provider, from the ones the catalog knows or any endpoint that is
 * compatible with them, and edits one. */
import { untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Form,
  IconChevronDown,
  IconChevronRight,
  IconExternalLink,
  IconPlus,
  IconSearch,
  IconX,
  If,
  List,
  ListItem,
  Row,
  Select,
  Skeleton,
  Stack,
  Text,
  TextField,
  Toast,
  signal,
} from '@hatch/ui';
import {
  API_TYPES,
  MAX_API_KEY,
  MAX_BASE_URL,
  MAX_FIRST_MODELS,
  MAX_PROVIDER_NAME,
  baseUrlOf,
  canMakeImages,
  changesEndpoint,
  newProvider,
  providerChanges,
  recommendedModels,
} from '../core/providers';
import type {
  ApiType,
  ModelChoice,
  Provider,
  ProviderFields,
  ProviderPreset,
  ProviderRequests,
} from '../core/providers';
import { errorText } from './context';
import type { Ctx } from './context';
import { FormDialog } from './FormDialog';
import type { Hold } from './FormDialog';
import { ModelSearch, choiceLine } from './model-search';
import { apiTypeName, baseUrlHint } from './provider-parts';
import type { Presets } from './provider-parts';
import { RetryNote } from './RetryNote';

/** The key as it is sent: a line break at its end is from copying. */
const keyProblem = (typed: string): string | null =>
  /\s/.test(typed.trim()) ? t('providers.form.apiKeySpaces') : null;

/** What is wrong with the name and the address. */
function connectionProblems(fields: ProviderFields): Record<string, string> {
  return {
    ...(fields.name.trim() ? {} : { name: t('common.required') }),
    ...(baseUrlOf(fields.baseUrl)
      ? {}
      : {
          baseUrl: t('providers.form.baseUrlInvalid', { max: MAX_BASE_URL }),
        }),
  };
}

/** `run`, with a failure as the form shows it. */
async function sent(run: Promise<void>): Promise<void> {
  try {
    await run;
  } catch (error) {
    throw new Error(errorText(error));
  }
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

function Connection(props: {
  fields: ProviderFields;
  /** It is the first part of its dialog. */
  first?: boolean;
  onChange: (part: Partial<ProviderFields>) => void;
}) {
  return (
    <Stack gap="lg" align="stretch">
      <TextField
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
        autoFocus={props.first}
        name="name"
        label={t('providers.form.name')}
        placeholder={t('providers.form.namePlaceholder')}
        maxLength={MAX_PROVIDER_NAME}
        value={props.fields.name}
        onChange={(name) => props.onChange({ name })}
      />
      <Select
        name="apiType"
        label={t('providers.form.apiType')}
        options={API_TYPES.map((value) => ({
          value,
          label: apiTypeName(value),
        }))}
        value={props.fields.apiType}
        onChange={(value) =>
          value && props.onChange({ apiType: value as ApiType })
        }
      />
      <TextField
        name="baseUrl"
        kind="url"
        label={t('providers.form.baseUrl')}
        description={baseUrlHint(props.fields.apiType)}
        placeholder="https://api.example.com/v1"
        value={props.fields.baseUrl}
        onChange={(baseUrl) => props.onChange({ baseUrl })}
      />
    </Stack>
  );
}

/** Which provider of the catalog this one is, or passes on. */
function CatalogLink(props: {
  presets: Presets;
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const options = () => {
    const known = (props.presets.value() ?? []).map(({ id, name }) => ({
      value: id,
      label: name,
    }));
    const now = props.value;
    return now && !known.some((one) => one.value === now)
      ? [{ value: now, label: now }, ...known]
      : known;
  };
  return (
    <Select
      name="catalogProviderId"
      label={t('providers.form.catalog')}
      description={t('providers.form.catalogDescription')}
      placeholder={t('providers.form.catalogNone')}
      searchable
      clearable
      options={options()}
      value={props.value}
      onChange={props.onChange}
    />
  );
}

/** `preset: undefined`: still to be chosen, `null`: any other endpoint. */
type Adding = { preset: ProviderPreset | null | undefined };

export function AddProvider(props: {
  ctx: Ctx;
  requests: ProviderRequests;
  presets: Presets;
  open: boolean;
  onClose: () => void;
  /** Also after a failure: the instance may have made it all the same. */
  onSaved: () => void;
}) {
  const adding = signal<Adding>({ preset: undefined });
  const close = () => {
    props.onClose();
    adding.set({ preset: undefined });
  };
  return (
    <FormDialog
      of={props.open ? adding() : null}
      size="lg"
      title={({ preset }) =>
        preset
          ? t('providers.addNamed', { name: preset.name })
          : preset === null
            ? t('providers.addCustom')
            : t('providers.add')
      }
      onClose={close}
    >
      {({ preset }, hold) =>
        preset === undefined ? (
          <Gallery
            presets={props.presets}
            onPick={(picked) => adding.set({ preset: picked })}
          />
        ) : (
          <NewProvider
            {...props}
            preset={preset}
            hold={hold}
            onBack={() => adding.set({ preset: undefined })}
            onCancel={close}
            onDone={() => {
              Toast.success(t('providers.added'));
              close();
            }}
          />
        )
      }
    </FormDialog>
  );
}

function Gallery(props: {
  presets: Presets;
  onPick: (preset: ProviderPreset | null) => void;
}) {
  const { presets } = props;
  const query = signal('');
  const shown = () => {
    const term = query().trim().toLowerCase();
    return (presets.value() ?? []).filter(
      (one) => one.name.toLowerCase().includes(term) || one.id.includes(term),
    );
  };
  const failed = () => presets.failed() !== null && !presets.asked();
  return (
    <Stack gap="md" align="stretch">
      <TextField
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
        autoFocus
        kind="search"
        labelHidden
        icon={IconSearch}
        label={t('providers.gallery.search')}
        placeholder={t('providers.gallery.search')}
        value={query()}
        onChange={query.set}
      />
      <List>
        <ListItem
          icon={IconPlus}
          title={t('providers.gallery.custom')}
          description={t('providers.gallery.customDescription')}
          onPress={() => props.onPick(null)}
        />
      </List>
      <If when={failed()}>
        <RetryNote
          title={t('providers.gallery.loadFailed')}
          description={errorText(presets.failed())}
          onRetry={() => void presets.refresh()}
        />
      </If>
      <If
        when={presets.value()}
        else={
          <If when={!failed()}>
            <Skeleton lines={3} />
          </If>
        }
      >
        <List
          items={shown()}
          getKey={(one) => one.id}
          empty={t('providers.gallery.empty')}
          renderItem={(one) => (
            <ListItem
              avatar={{
                name: one().name,
                shape: 'tile',
                colorKey: one().id,
              }}
              title={one().name}
              description={hostOf(one().baseUrl)}
              onPress={() => props.onPick(one())}
            />
          )}
        />
      </If>
    </Stack>
  );
}

function NewProvider(props: {
  ctx: Ctx;
  requests: ProviderRequests;
  presets: Presets;
  preset: ProviderPreset | null;
  hold: Hold;
  onBack: () => void;
  onCancel: () => void;
  onDone: () => void;
  onSaved: () => void;
}) {
  const { preset, requests } = props;
  const fields = signal<ProviderFields>({
    name: preset?.name ?? '',
    apiType: preset?.apiType ?? 'openai-completions',
    baseUrl: preset?.baseUrl ?? '',
    apiKey: '',
    catalogProviderId: preset?.id ?? null,
  });
  const change = (part: Partial<ProviderFields>) => {
    fields.set({ ...untracked(fields), ...part });
    props.hold(true);
  };
  /** Name, type and address of a known one, which seldom change. */
  const advanced = signal(false);
  const start = signal<readonly ModelChoice[]>(
    preset ? recommendedModels(preset) : [],
  );
  if (preset && preset.recommended.length > 0)
    void requests.recommended(preset).then(start.set, () => {
      // Their ids show all the same.
    });
  /** `null`: the ones it starts with by itself. */
  const picked = signal<readonly ModelChoice[] | null>(null);
  const models = () => picked() ?? start();
  const setModels = (next: readonly ModelChoice[]) => {
    picked.set(next);
    props.hold(true);
  };
  const full = () => models().length >= MAX_FIRST_MODELS;
  /** Its end closes the window, with whatever is written until then, or
   * whatever is open by then. */
  const saving = signal(false);

  const validate = () => {
    const now = untracked(fields);
    const connection = connectionProblems(now);
    // A problem nobody sees cannot be fixed.
    if (Object.keys(connection).length > 0) advanced.set(true);
    const key = now.apiKey.trim()
      ? keyProblem(now.apiKey)
      : t('common.required');
    return { ...connection, ...(key ? { apiKey: key } : {}) };
  };
  const save = async () => {
    props.hold(true);
    saving.set(true);
    try {
      await sent(
        requests.create(
          newProvider(
            untracked(fields),
            // A custom one gets what was picked, and nothing by itself.
            untracked(picked) ?? (preset ? null : []),
          ),
        ),
      );
    } finally {
      saving.set(false);
      props.onSaved();
    }
    props.onDone();
  };
  const connection = (first: boolean) => (
    <Connection fields={fields()} first={first} onChange={change} />
  );
  return (
    <Form
      id="new-ai-provider"
      saveDraft={false}
      disabled={saving()}
      validate={validate}
      onSubmit={save}
    >
      {preset ? null : connection(true)}
      <TextField
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
        autoFocus={preset !== null}
        name="apiKey"
        kind="secret"
        label={t('providers.form.apiKey')}
        description={t('providers.form.apiKeyStored')}
        placeholder="sk-…"
        maxLength={MAX_API_KEY}
        value={fields().apiKey}
        onChange={(apiKey) => change({ apiKey })}
      />
      {preset?.apiKeyUrl ? (
        <Row>
          <Button
            size="sm"
            icon={IconExternalLink}
            label={t('providers.form.getApiKey')}
            onPress={() =>
              void props.ctx
                .openUrl(preset.apiKeyUrl as string)
                .catch((error) =>
                  Toast.error(
                    t('providers.form.getApiKeyFailed'),
                    errorText(error),
                  ),
                )
            }
          />
        </Row>
      ) : null}
      {preset ? null : (
        <CatalogLink
          presets={props.presets}
          value={fields().catalogProviderId}
          onChange={(catalogProviderId) => change({ catalogProviderId })}
        />
      )}
      <Stack gap="sm" align="stretch">
        <Text weight="strong">{t('providers.form.models')}</Text>
        <If when={models().length > 0}>
          <List
            items={models()}
            getKey={(model) => model.modelId}
            renderItem={(model) => (
              <ListItem
                title={model().name}
                description={[
                  choiceLine(model()),
                  !model().catalogRef && t('providers.model.custom'),
                ]
                  .filter((part) => part)
                  .join(' · ')}
                wrap
                disabled={saving()}
                actions={[
                  {
                    icon: IconX,
                    label: t('providers.removeNamed', { name: model().name }),
                    onPress: () =>
                      setModels(
                        untracked(models).filter(
                          (one) => one.modelId !== untracked(model).modelId,
                        ),
                      ),
                  },
                ]}
              />
            )}
          />
        </If>
        <If
          when={!full()}
          else={
            <Text size="sm" tone="muted">
              {t('providers.form.modelsFull', { max: MAX_FIRST_MODELS })}
            </Text>
          }
        >
          <ModelSearch
            requests={requests}
            scope={fields().catalogProviderId}
            kind={canMakeImages(fields().apiType) ? null : 'chat'}
            exclude={new Set(models().map((model) => model.modelId))}
            quiet
            disabled={saving()}
            description={t('providers.form.modelsHint')}
            onPick={(model) => setModels([...untracked(models), model])}
          />
        </If>
      </Stack>
      {preset ? (
        <Stack gap="lg" align="stretch">
          <Row>
            <Button
              kind="subtle"
              size="sm"
              icon={advanced() ? IconChevronDown : IconChevronRight}
              label={
                advanced()
                  ? t('providers.form.advancedHide')
                  : t('providers.form.advancedShow')
              }
              onPress={() => advanced.set(!untracked(advanced))}
            />
          </Row>
          <If when={advanced()}>{connection(false)}</If>
        </Stack>
      ) : null}
      <Row gap="sm" justify="end" wrap>
        <Button
          label={t('providers.back')}
          disabled={saving()}
          onPress={props.onBack}
        />
        <Button
          label={t('providers.cancel')}
          disabled={saving()}
          onPress={props.onCancel}
        />
        <Button type="submit" kind="primary" label={t('providers.add')} />
      </Row>
    </Form>
  );
}

export function EditProvider(props: {
  requests: ProviderRequests;
  presets: Presets;
  /** `null`: closed. */
  provider: Provider | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  return (
    <FormDialog
      of={props.provider}
      title={() => t('providers.edit')}
      onClose={props.onClose}
    >
      {(provider, hold) => (
        <ProviderForm {...props} provider={provider} hold={hold} />
      )}
    </FormDialog>
  );
}

function ProviderForm(props: {
  requests: ProviderRequests;
  presets: Presets;
  provider: Provider;
  hold: Hold;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { provider } = props;
  const fields = signal<ProviderFields>({
    name: provider.name,
    apiType: provider.apiType,
    baseUrl: provider.baseUrl,
    apiKey: '',
    catalogProviderId: provider.catalogProviderId,
  });
  const change = (part: Partial<ProviderFields>) => {
    fields.set({ ...untracked(fields), ...part });
    props.hold(true);
  };
  const keyNeeded = (now: ProviderFields) => {
    if (now.apiKey.trim()) return keyProblem(now.apiKey);
    if (!provider.hasApiKey) return t('providers.form.apiKeyMissing');
    return changesEndpoint(provider, now)
      ? t('providers.form.apiKeyAgain')
      : null;
  };
  /** Its end closes the window, with whatever is written until then, or
   * whatever is open by then. */
  const saving = signal(false);
  const save = async () => {
    const changes = providerChanges(provider, untracked(fields));
    if (changes) {
      props.hold(true);
      saving.set(true);
      try {
        await sent(props.requests.update(provider.id, changes));
      } finally {
        saving.set(false);
        props.onSaved();
      }
      Toast.success(t('providers.updated'));
    }
    props.onClose();
  };
  return (
    <Form
      id="edit-ai-provider"
      saveDraft={false}
      disabled={saving()}
      validate={() => {
        const now = untracked(fields);
        const key = keyNeeded(now);
        return { ...connectionProblems(now), ...(key ? { apiKey: key } : {}) };
      }}
      onSubmit={save}
    >
      <Connection fields={fields()} first onChange={change} />
      <TextField
        name="apiKey"
        kind="secret"
        label={t('providers.form.apiKey')}
        description={t('providers.form.apiKeyStored')}
        placeholder={
          provider.hasApiKey ? t('providers.form.apiKeyKeep') : 'sk-…'
        }
        maxLength={MAX_API_KEY}
        value={fields().apiKey}
        onChange={(apiKey) => change({ apiKey })}
      />
      <CatalogLink
        presets={props.presets}
        value={fields().catalogProviderId}
        onChange={(catalogProviderId) => change({ catalogProviderId })}
      />
      <Row gap="sm" justify="end">
        <Button
          label={t('providers.cancel')}
          disabled={saving()}
          onPress={props.onClose}
        />
        <Button type="submit" kind="primary" label={t('providers.save')} />
      </Row>
    </Form>
  );
}
