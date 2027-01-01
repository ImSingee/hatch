/** Adds models to a provider, one press each, and edits one: what is left
 * blank follows the entry of the catalog the form shows. */
import { View, cleanup, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Card,
  Each,
  Form,
  If,
  NumberField,
  Row,
  Select,
  Stack,
  Text,
  TextArea,
  TextField,
  Toast,
  signal,
} from '@hatch/ui';
import {
  MAX_MODEL_DESCRIPTION,
  MAX_MODEL_ID,
  MAX_MODEL_NAME,
  NO_OVERRIDES,
  isImageModelId,
  modelChanges,
  modelFields,
} from '../core/providers';
import type {
  ChatOverrides,
  ModelChoice,
  ModelFields,
  ModelKind,
  Provider,
  ProviderModel,
  ProviderRequests,
} from '../core/providers';
import {
  FALLBACK_CONTEXT_WINDOW,
  resolveLimits,
  resolveNativeWebSearch,
  supportsNativeWebSearch,
} from '../core/shared/model-limits.gen';
import type { CatalogLimits } from '../core/shared/model-limits.gen';
import { errorText } from './context';
import { FormDialog } from './FormDialog';
import type { Hold } from './FormDialog';
import { DeskModeContext } from './desk-mode';
import { FieldPair } from './desk/kit';
import { TextLink, Words } from './desk/parts';
import { OnDesk } from './OnDesk';
import { ModelSearch } from './model-search';
import { catalogProviderName, numberText } from './provider-parts';
import type { Presets } from './provider-parts';

export function AddModel(props: {
  requests: ProviderRequests;
  /** The provider it was opened for; `null`: closed. */
  to: Provider | null;
  /** That provider as it is now: what it has is not offered. */
  provider: Provider | undefined;
  onClose: () => void;
  onPick: (provider: Provider, choice: ModelChoice) => void;
}) {
  return (
    <FormDialog
      of={props.to}
      title={({ name }) => t('providers.model.addTo', { name })}
      description={() => t('providers.model.addDescription')}
      onClose={props.onClose}
    >
      {({ id }) => (
        <ModelSearch
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened to type here
          autoFocus
          requests={props.requests}
          scope={props.provider?.catalogProviderId ?? null}
          kind={props.provider?.canMakeImages ? null : 'chat'}
          fetchFrom={props.provider?.hasApiKey ? id : undefined}
          exclude={
            new Set(props.provider?.models.map((model) => model.modelId))
          }
          onPick={(choice) => {
            const provider = untracked(() => props.provider);
            if (provider) props.onPick(provider, choice);
          }}
        />
      )}
    </FormDialog>
  );
}

export type EditedModel = { provider: Provider; model: ProviderModel };

export function EditModel(props: {
  requests: ProviderRequests;
  presets: Presets;
  /** `null`: closed. */
  edited: EditedModel | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  return (
    <FormDialog
      of={props.edited}
      title={() => t('providers.model.edit')}
      onClose={props.onClose}
    >
      {({ provider, model }, hold) => (
        <ModelForm {...props} provider={provider} model={model} hold={hold} />
      )}
    </FormDialog>
  );
}

type Toggle = 'catalog' | 'on' | 'off';
const toggleOf = (value: boolean | null): Toggle =>
  value === null ? 'catalog' : value ? 'on' : 'off';
const valueOf = (toggle: string | null): boolean | null =>
  toggle === 'on' ? true : toggle === 'off' ? false : null;

function ToggleField(props: {
  label: string;
  description: string;
  value: boolean | null;
  /** What the catalog says; `undefined`: nothing, or not read yet. */
  follows: boolean | undefined;
  onChange: (value: boolean | null) => void;
}) {
  const follow = () =>
    props.follows === undefined
      ? t('providers.model.follow')
      : props.follows
        ? t('providers.model.followOn')
        : t('providers.model.followOff');
  return (
    <Select
      label={props.label}
      description={props.description}
      options={[
        { value: 'catalog', label: follow() },
        { value: 'on', label: t('providers.model.on') },
        { value: 'off', label: t('providers.model.off') },
      ]}
      value={toggleOf(props.value)}
      onChange={(value) => props.onChange(valueOf(value))}
    />
  );
}

function ModelForm(props: {
  requests: ProviderRequests;
  presets: Presets;
  provider: Provider;
  model: ProviderModel;
  hold: Hold;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { model, presets, provider, requests } = props;
  const { apiType } = provider;
  const windows = DeskModeContext();
  const fields = signal<ModelFields>(modelFields(model));
  const change = (part: Partial<ModelFields>) => {
    fields.set({ ...untracked(fields), ...part });
    props.hold(true);
  };
  const override = (part: Partial<ChatOverrides>) =>
    change({ overrides: { ...untracked(fields).overrides, ...part } });
  const image = () => fields().kind === 'image';
  const left = new AbortController();
  cleanup(() => left.abort());

  /** The entry it is saved with, once that is read. */
  const entry = signal<ModelChoice | null>(null);
  const entryFailed = signal(false);
  if (model.catalogRef && model.inCatalog)
    void requests
      .catalogEntry(model.catalogRef, left.signal)
      .then(entry.set, () => entryFailed.set(true));
  const suggestions = signal<readonly string[]>([]);
  if (provider.canMakeImages)
    void requests.imageModelIds(provider.id, left.signal).then(
      suggestions.set,
      // Any id can be typed.
      () => undefined,
    );

  const linking = signal(false);
  const chosen = () => fields().catalog;
  const linked = () => {
    const now = chosen();
    return now === undefined
      ? model.catalogRef !== null && model.inCatalog
      : now !== null;
  };
  const linkedName = () => {
    const now = chosen() ?? entry();
    return now?.catalogRef
      ? `${catalogProviderName(presets, now.catalogRef)} · ${now.name}`
      : (model.catalogRef ?? '');
  };
  /** The catalog's values; `null` while they are not known. */
  const limits = (): CatalogLimits | null => {
    const now = chosen();
    if (now !== undefined) return now?.limits ?? {};
    if (!linked()) return {};
    return entry()?.limits ?? null;
  };
  const blankText = (known: number | undefined) =>
    known ? t('providers.model.follow') : t('web.providers.model.useDefault');
  const contextHint = () => {
    const known = limits();
    if (!known) return undefined;
    return known.contextWindow
      ? t('providers.model.catalogValue', {
          value: numberText(known.contextWindow),
        })
      : t('providers.model.blankUses', {
          value: numberText(FALLBACK_CONTEXT_WINDOW),
        });
  };
  const maxTokensHint = () => {
    const known = limits();
    if (!known) return undefined;
    const value = numberText(
      resolveLimits(
        {
          reasoning: null,
          contextWindow: fields().overrides.contextWindow,
          maxTokens: null,
        },
        known,
      ).maxTokens,
    );
    return known.maxTokens
      ? t('providers.model.catalogValue', { value })
      : t('providers.model.blankUses', { value });
  };

  const validate = () => {
    const now = untracked(fields);
    const id = now.modelId.trim();
    const found: Record<string, string> = {};
    if (!id) found.modelId = t('common.required');
    else if (now.kind === 'image' && !isImageModelId(id))
      found.modelId = t('providers.model.imageIdInvalid');
    if (now.kind === 'chat')
      for (const field of ['contextWindow', 'maxTokens'] as const) {
        const value = now.overrides[field];
        if (value !== null && !(Number.isInteger(value) && value > 0))
          found[field] = t('providers.model.tokensInvalid');
      }
    return found;
  };
  /** Its end closes the window, with whatever is written until then, or
   * whatever is open by then. */
  const saving = signal(false);
  const save = async () => {
    const changes = modelChanges(model, untracked(fields), apiType);
    if (changes) {
      props.hold(true);
      saving.set(true);
      try {
        await requests.updateModel(model.id, changes);
      } catch (error) {
        throw new Error(errorText(error));
      } finally {
        saving.set(false);
        props.onSaved();
      }
      Toast.success(t('providers.model.updated'));
    }
    props.onClose();
  };

  const searchEntry = () => (
    <ModelSearch
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened to type here
      autoFocus
      requests={requests}
      scope={null}
      kind={fields().kind}
      catalogOnly
      from={(ref) => catalogProviderName(presets, ref)}
      quiet
      disabled={saving()}
      onPick={(choice) => {
        linking.set(false);
        change({ catalog: choice });
      }}
    />
  );

  return (
    <Form
      id="edit-ai-model"
      saveDraft={false}
      disabled={saving()}
      validate={validate}
      onSubmit={save}
    >
      <FieldPair>
        <Select
          label={t('providers.model.kind')}
          description={
            windows()
              ? undefined
              : provider.canMakeImages
                ? t('providers.model.kindDescription')
                : t('providers.model.noImages')
          }
          options={[
            { value: 'chat', label: t('providers.model.chat') },
            {
              value: 'image',
              label: t('providers.model.image'),
              disabled: !provider.canMakeImages,
            },
          ]}
          value={fields().kind}
          onChange={(kind) => {
            if (!kind) return;
            const { catalog } = untracked(fields);
            change({
              kind: kind as ModelKind,
              // An entry describes one kind.
              catalog: catalog && catalog.kind !== kind ? undefined : catalog,
            });
          }}
        />
        <TextField
          name="modelId"
          kind="code"
          label={t('providers.model.id')}
          maxLength={MAX_MODEL_ID}
          value={fields().modelId}
          onChange={(modelId) => change({ modelId })}
        />
      </FieldPair>
      <If when={image() && suggestions().length > 0}>
        <Row gap="xs" wrap>
          <Text size="sm" tone="muted">
            {t('providers.model.suggestions')}
          </Text>
          <Each of={suggestions()}>
            {(id) => (
              <Button
                size="sm"
                kind="tint"
                label={id()}
                disabled={saving()}
                onPress={() => change({ modelId: untracked(id) })}
              />
            )}
          </Each>
        </Row>
      </If>
      <OnDesk
        desk={() => (
          <View class="gap-3 self-stretch">
            <View class="flex-row flex-wrap items-center justify-between gap-3 rounded-(--radius-md) bg-muted px-3 py-2.5">
              <View class="min-w-0 flex-1" style={{ flexBasis: 200 }}>
                <Words strong cut>
                  {linked()
                    ? t('providers.model.catalog', { name: linkedName() })
                    : t('providers.model.noCatalog')}
                </Words>
                <Words size="xs" tone="muted">
                  {linked()
                    ? t('providers.model.followHint')
                    : t('providers.model.noCatalogHint')}
                </Words>
                <If when={chosen() === undefined && entryFailed()}>
                  <Words size="xs" tone="danger">
                    {t('providers.model.entryFailed')}
                  </Words>
                </If>
              </View>
              <View class="flex-row items-center gap-3">
                <TextLink
                  label={
                    linked()
                      ? t('providers.model.changeCatalog')
                      : t('providers.model.linkCatalog')
                  }
                  onPress={() => linking.set(!untracked(linking))}
                />
                <If when={linked()}>
                  <TextLink
                    label={t('providers.model.unlinkCatalog')}
                    onPress={() => change({ catalog: null })}
                  />
                </If>
              </View>
            </View>
            <If when={linking()}>{searchEntry()}</If>
          </View>
        )}
        else={() => (
          <Card padding="sm">
            <Stack gap="sm" align="stretch">
              <Stack gap="xs" align="stretch">
                <Text size="sm" weight="strong">
                  {linked()
                    ? t('providers.model.catalog', { name: linkedName() })
                    : t('providers.model.noCatalog')}
                </Text>
                <Text size="sm" tone="muted">
                  {linked()
                    ? t('providers.model.followHint')
                    : t('providers.model.noCatalogHint')}
                </Text>
                <If when={chosen() === undefined && entryFailed()}>
                  <Text size="sm" tone="danger">
                    {t('providers.model.entryFailed')}
                  </Text>
                </If>
              </Stack>
              <Row gap="sm" wrap>
                <Button
                  size="sm"
                  label={
                    linking()
                      ? t('providers.model.keepCatalog')
                      : linked()
                        ? t('providers.model.changeCatalog')
                        : t('providers.model.linkCatalog')
                  }
                  disabled={saving()}
                  onPress={() => linking.set(!untracked(linking))}
                />
                <If when={linked() && !linking()}>
                  <Button
                    size="sm"
                    label={t('providers.model.unlinkCatalog')}
                    disabled={saving()}
                    onPress={() => change({ catalog: null })}
                  />
                </If>
              </Row>
              <If when={linking()}>{searchEntry()}</If>
            </Stack>
          </Card>
        )}
      />
      <TextField
        name="name"
        label={t('providers.model.name')}
        description={t('providers.model.nameDescription')}
        placeholder={fields().modelId.trim()}
        maxLength={MAX_MODEL_NAME}
        value={fields().name}
        onChange={(name) => change({ name })}
      />
      <If
        when={image()}
        else={
          <Stack gap="lg" align="stretch">
            <FieldPair>
              <NumberField
                name="contextWindow"
                label={t('providers.model.contextWindow')}
                description={contextHint()}
                placeholder={blankText(limits()?.contextWindow)}
                min={1}
                step={1000}
                value={fields().overrides.contextWindow}
                onChange={(contextWindow) => override({ contextWindow })}
              />
              <NumberField
                name="maxTokens"
                label={t('providers.model.maxTokens')}
                description={maxTokensHint()}
                placeholder={blankText(limits()?.maxTokens)}
                min={1}
                step={256}
                value={fields().overrides.maxTokens}
                onChange={(maxTokens) => override({ maxTokens })}
              />
            </FieldPair>
            <ToggleField
              label={t('providers.model.reasoning')}
              description={t('providers.model.reasoningDescription')}
              value={fields().overrides.reasoning}
              follows={limits()?.reasoning}
              onChange={(reasoning) => override({ reasoning })}
            />
            {supportsNativeWebSearch(apiType) ? (
              <ToggleField
                label={t('providers.model.webSearch')}
                description={
                  apiType === 'openai-responses'
                    ? t('providers.model.webSearchResponses')
                    : t('providers.model.webSearchDescription')
                }
                value={fields().overrides.nativeWebSearch}
                follows={
                  limits()
                    ? resolveNativeWebSearch(
                        null,
                        limits()?.nativeWebSearch,
                        apiType,
                      )
                    : undefined
                }
                onChange={(nativeWebSearch) => override({ nativeWebSearch })}
              />
            ) : null}
            <If when={!windows()}>
              <Row>
                <Button
                  size="sm"
                  label={t('providers.model.reset')}
                  disabled={
                    saving() ||
                    Object.values(fields().overrides).every(
                      (value) => value === null,
                    )
                  }
                  onPress={() => change({ overrides: NO_OVERRIDES })}
                />
              </Row>
            </If>
          </Stack>
        }
      >
        <TextArea
          name="description"
          label={t('providers.model.bestFor')}
          description={t('providers.model.bestForDescription')}
          placeholder={t('providers.model.bestForPlaceholder')}
          maxLength={MAX_MODEL_DESCRIPTION}
          value={fields().description}
          onChange={(description) => change({ description })}
        />
      </If>
      <Row gap="sm" justify="end">
        <If when={windows() && !image()}>
          <View class="flex-1 flex-row">
            <Button
              kind="subtle"
              label={t('providers.model.reset')}
              disabled={saving()}
              onPress={() => change({ overrides: NO_OVERRIDES })}
            />
          </View>
        </If>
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
