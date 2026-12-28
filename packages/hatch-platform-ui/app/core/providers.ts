/**
 * The AI providers of the instance, their models, the model catalog and the
 * default models of Apps (`ProviderService`, `ModelService`, `CatalogService`,
 * `AppService`), as the web's page of them has it. Everyone on the instance
 * shares them. Pure readers of the Connect JSON answers, which leave out a
 * false, a zero and an empty text; what a form sends; and the requests.
 */
import { UiError } from './errors';
import type { Instance } from './instance';
import { supportsNativeWebSearch } from './shared/model-limits.gen';
import type { CatalogLimits } from './shared/model-limits.gen';
import { record } from './types';

export const API_TYPES = [
  'anthropic-messages',
  'openai-responses',
  'openai-completions',
] as const;
export type ApiType = (typeof API_TYPES)[number];
/** `chat` runs the Agent, `image` makes pictures. */
export type ModelKind = 'chat' | 'image';

/** What the user set over the catalog; `null` follows it. */
export type ChatOverrides = {
  reasoning: boolean | null;
  nativeWebSearch: boolean | null;
  contextWindow: number | null;
  maxTokens: number | null;
};

export type ProviderModel = {
  id: string;
  /** What the provider calls it. */
  modelId: string;
  name: string;
  kind: ModelKind;
  /** What an image model is good at. */
  description: string;
  enabled: boolean;
  /** The entry of the catalog it takes its details from. */
  catalogRef: string | null;
  /** The catalog has that entry still. */
  inCatalog: boolean;
  /** `null` for an image model. */
  chat: {
    contextWindow: number;
    /** Some value differs from the catalog's. */
    differs: boolean;
    overrides: ChatOverrides;
  } | null;
};

export type Provider = {
  id: string;
  name: string;
  apiType: ApiType;
  baseUrl: string;
  enabled: boolean;
  catalogProviderId: string | null;
  hasApiKey: boolean;
  canMakeImages: boolean;
  models: readonly ProviderModel[];
};

/** A provider the catalog knows how to reach. */
export type ProviderPreset = {
  id: string;
  name: string;
  apiType: ApiType;
  baseUrl: string;
  /** Where to make a key. */
  apiKeyUrl: string | null;
  /** The ids of the models it starts with. */
  recommended: readonly string[];
};

/** A model someone can add: from the catalog, from the provider's own list, or
 * by its id alone. */
export type ModelChoice = {
  modelId: string;
  name: string;
  kind: ModelKind;
  /** `null`: the catalog does not know it. */
  catalogRef: string | null;
  limits: CatalogLimits;
};

export type CatalogStatus = {
  modelCount: number;
  /** The data in use is from then. */
  changedAt: string;
  checkedAt: string | null;
  autoUpdate: boolean;
  /** `''`: the default one. */
  sourceUrl: string;
  effectiveSourceUrl: string;
  /** Why the last check failed, in the server's words. */
  lastError: string | null;
};

export type DefaultModel = { id: string; name: string; providerName: string };
export type AppDefault = {
  /** The model Apps use now. */
  model: DefaultModel | null;
  /** Someone chose it; otherwise it is the first one. */
  chosen: boolean;
  /** It is turned off, and what uses it fails. */
  unavailable: boolean;
  options: readonly DefaultModel[];
};
export type AppDefaults = Record<ModelKind, AppDefault>;

type Fields = Record<string, unknown>;

function invalid(what: string): UiError {
  return new UiError('invalid_response', `The instance sent no ${what}.`);
}

const text = (value: unknown): string =>
  typeof value === 'string' ? value : '';
const textOrNull = (value: unknown): string | null => text(value) || null;
const number = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const flagOrNull = (value: unknown): boolean | null =>
  typeof value === 'boolean' ? value : null;
const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((one) => typeof one === 'string') : [];
const entries = (value: unknown, id = 'id'): Fields[] =>
  Array.isArray(value)
    ? value.filter((entry) => record(entry) && text(entry[id]) !== '')
    : [];
const kindOf = (value: unknown): ModelKind =>
  value === 'image' ? 'image' : 'chat';
const apiTypeOf = (value: unknown): ApiType =>
  API_TYPES.find((one) => one === value) ?? 'openai-completions';

function readModel(value: Fields): ProviderModel {
  const chat = record(value.chat) ? value.chat : null;
  return {
    id: text(value.id),
    modelId: text(value.modelId),
    name: text(value.name) || text(value.modelId),
    kind: kindOf(value.kind),
    description: text(value.description),
    enabled: value.enabled === true,
    catalogRef: textOrNull(value.catalogRef),
    inCatalog: value.inCatalog === true,
    chat: chat && {
      contextWindow: number(chat.contextWindow) ?? 0,
      differs: texts(chat.overridden).length > 0,
      overrides: {
        reasoning: flagOrNull(chat.reasoningOverride),
        nativeWebSearch: flagOrNull(chat.nativeWebSearchOverride),
        contextWindow: number(chat.contextWindowOverride) ?? null,
        maxTokens: number(chat.maxTokensOverride) ?? null,
      },
    },
  };
}

export function readProviders(value: unknown): Provider[] {
  if (!record(value)) throw invalid('providers');
  return entries(value.providers).map((one) => ({
    id: text(one.id),
    name: text(one.name),
    apiType: apiTypeOf(one.apiType),
    baseUrl: text(one.baseUrl),
    enabled: one.enabled === true,
    catalogProviderId: textOrNull(one.catalogProviderId),
    hasApiKey: one.hasApiKey === true,
    canMakeImages: one.canGenerateImages === true,
    models: entries(one.models).map(readModel),
  }));
}

export function readPresets(value: unknown): ProviderPreset[] {
  if (!record(value)) throw invalid('catalog providers');
  return entries(value.providers).map((one) => ({
    id: text(one.id),
    name: text(one.name) || text(one.id),
    apiType: apiTypeOf(one.apiType),
    baseUrl: text(one.baseUrl),
    apiKeyUrl: textOrNull(one.apiKeyUrl),
    recommended: texts(one.recommendedModels),
  }));
}

export function readCatalogModels(value: unknown): {
  models: ModelChoice[];
  total: number;
} {
  if (!record(value)) throw invalid('catalog models');
  return {
    models: entries(value.models, 'ref').map((one) => {
      const kind = kindOf(one.kind);
      const search = flagOrNull(one.nativeWebSearch);
      return {
        modelId: text(one.modelId),
        name: text(one.name) || text(one.modelId),
        kind,
        catalogRef: text(one.ref),
        limits:
          kind === 'image'
            ? {}
            : {
                reasoning: one.reasoning === true,
                ...(search === null ? {} : { nativeWebSearch: search }),
                contextWindow: number(one.contextWindow),
                maxTokens: number(one.maxTokens),
              },
      };
    }),
    total: number(value.total) ?? 0,
  };
}

export function readRemoteModels(value: unknown): ModelChoice[] {
  if (!record(value)) throw invalid('models of the provider');
  return entries(value.models, 'modelId').map((one) => ({
    modelId: text(one.modelId),
    name: text(one.name) || text(one.modelId),
    kind: 'chat',
    // The instance finds the entry itself, by the id.
    catalogRef: null,
    limits: {},
  }));
}

export function readCatalogStatus(value: unknown): CatalogStatus {
  const status = record(value) ? value.status : null;
  if (!record(status)) throw invalid('catalog status');
  return {
    modelCount: number(status.modelCount) ?? 0,
    changedAt: text(status.lastUpdatedAt) || text(status.generatedAt),
    checkedAt: textOrNull(status.lastCheckedAt),
    autoUpdate: status.autoUpdate === true,
    sourceUrl: text(status.sourceUrl),
    effectiveSourceUrl: text(status.effectiveSourceUrl),
    lastError: textOrNull(status.lastError),
  };
}

export function readAppDefaults(value: unknown): AppDefaults {
  const defaults = record(value) ? value.defaults : null;
  if (!record(defaults)) throw invalid('default models');
  const model = (one: Fields): DefaultModel => ({
    id: text(one.id),
    name: text(one.name) || text(one.modelId),
    providerName: text(one.providerName),
  });
  const read = (one: unknown, options: unknown): AppDefault => {
    const entry = record(one) ? one : {};
    return {
      model:
        record(entry.model) && text(entry.model.id) ? model(entry.model) : null,
      chosen: entry.source === 'setting',
      unavailable: entry.unavailable === true,
      options: entries(options).map(model),
    };
  };
  return {
    chat: read(defaults.chat, defaults.chatModels),
    image: read(defaults.image, defaults.imageModels),
  };
}

/** The base URL as the instance keeps it; `null` for one it refuses. */
export function baseUrlOf(typed: string): string | null {
  const url = typed.trim().replace(/\/+$/, '');
  if (url.length > MAX_BASE_URL) return null;
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol) ? url : null;
  } catch {
    return null;
  }
}

export const MAX_PROVIDER_NAME = 120;
export const MAX_BASE_URL = 500;
export const MAX_API_KEY = 4096;
export const MAX_MODEL_ID = 200;
export const MAX_MODEL_NAME = 200;
export const MAX_MODEL_DESCRIPTION = 200;
/** Models a provider can be made with. */
export const MAX_FIRST_MODELS = 100;

/** The rule for the id of an image model; a chat model's can be anything. */
export const isImageModelId = (id: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(id);

/** The API types with a driver for pictures: what a provider that is still to
 * be made can do. One that is there says so itself (`canMakeImages`). */
export const canMakeImages = (apiType: ApiType): boolean =>
  apiType !== 'anthropic-messages';

/** The kind to add a model as: a picture's id fits only a provider that can
 * make pictures. */
export const kindFor = (choice: ModelChoice, images: boolean): ModelKind =>
  choice.kind === 'image' && images ? 'image' : 'chat';

/** The catalog's provider of an entry: `<provider>/<model id>`, where the id
 * may have slashes too. */
export const catalogProviderOf = (ref: string): string =>
  ref.slice(0, Math.max(0, ref.indexOf('/')));

/** What the fields of a provider hold. */
export type ProviderFields = {
  name: string;
  apiType: ApiType;
  baseUrl: string;
  /** `''`: not typed. */
  apiKey: string;
  catalogProviderId: string | null;
};

/** The key goes only to the endpoint it was typed for: another one needs it
 * again. */
export const changesEndpoint = (
  provider: Provider,
  fields: ProviderFields,
): boolean =>
  (baseUrlOf(fields.baseUrl) ?? fields.baseUrl) !== provider.baseUrl ||
  fields.apiType !== provider.apiType;

/** What `CreateProvider` is asked. `models: null`: the ones it starts with by
 * itself. */
export function newProvider(
  fields: ProviderFields,
  models: readonly ModelChoice[] | null,
): Fields {
  const images = canMakeImages(fields.apiType);
  return {
    ...(fields.catalogProviderId
      ? { catalogProviderId: fields.catalogProviderId }
      : {}),
    name: fields.name.trim(),
    apiType: fields.apiType,
    baseUrl: baseUrlOf(fields.baseUrl) ?? fields.baseUrl,
    apiKey: fields.apiKey.trim(),
    ...(models === null
      ? {}
      : models.length === 0
        ? { noModels: true }
        : {
            models: models.map((model) => ({
              modelId: model.modelId,
              kind: kindFor(model, images),
            })),
          }),
  };
}

/** What `UpdateProvider` is asked: only what was changed, so that a change
 * someone else made meanwhile stays; `null` for nothing. A key takes the
 * endpoint along that it was typed for, or it would go to whatever address the
 * provider has by now. */
export function providerChanges(
  provider: Provider,
  fields: ProviderFields,
): Fields | null {
  const name = fields.name.trim();
  const baseUrl = baseUrlOf(fields.baseUrl) ?? fields.baseUrl;
  const apiKey = fields.apiKey.trim();
  const { catalogProviderId } = fields;
  const changes: Fields = {
    ...(name === provider.name ? {} : { name }),
    ...(apiKey || fields.apiType !== provider.apiType
      ? { apiType: fields.apiType }
      : {}),
    ...(apiKey || baseUrl !== provider.baseUrl ? { baseUrl } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(catalogProviderId === provider.catalogProviderId
      ? {}
      : catalogProviderId
        ? { catalogProviderId }
        : { clearCatalogProvider: true }),
  };
  return Object.keys(changes).length > 0 ? changes : null;
}

/** What the fields of a model hold. */
export type ModelFields = {
  kind: ModelKind;
  modelId: string;
  /** `''`: the catalog's name, else the id. */
  name: string;
  description: string;
  overrides: ChatOverrides;
  /** The entry of the catalog the user chose; `null`: none any more;
   * `undefined`: as it was. */
  catalog: ModelChoice | null | undefined;
};

export const modelFields = (model: ProviderModel): ModelFields => ({
  kind: model.kind,
  modelId: model.modelId,
  name: model.name,
  description: model.description,
  overrides: model.chat?.overrides ?? NO_OVERRIDES,
  catalog: undefined,
});

export const NO_OVERRIDES: ChatOverrides = {
  reasoning: null,
  nativeWebSearch: null,
  contextWindow: null,
  maxTokens: null,
};

/** The names of the overrides in `reset_fields`. */
const RESET: Record<keyof ChatOverrides, string> = {
  reasoning: 'reasoning',
  nativeWebSearch: 'native_web_search',
  contextWindow: 'context_window',
  maxTokens: 'max_tokens',
};

/** What `UpdateModel` is asked: only what was changed; `null` for nothing. An
 * empty name leaves it to the instance, which knows the entry the model has
 * after the change. */
export function modelChanges(
  model: ProviderModel,
  fields: ModelFields,
  apiType: ApiType,
): Fields | null {
  const modelId = fields.modelId.trim();
  const { catalog, kind } = fields;
  const name = fields.name.trim();
  const description = fields.description.trim();
  const changes: Fields = {
    ...(kind === model.kind ? {} : { kind }),
    ...(modelId === model.modelId ? {} : { modelId }),
    ...(name === model.name ? {} : { name }),
    // Only an image model shows one.
    ...(kind === 'image' && description !== model.description
      ? { description }
      : {}),
    ...(catalog === undefined
      ? {}
      : catalog === null
        ? { noCatalog: true }
        : { catalogRef: catalog.catalogRef }),
  };
  if (kind === 'chat') {
    const before = model.chat?.overrides ?? NO_OVERRIDES;
    const resetFields: string[] = [];
    for (const field of Object.keys(RESET) as (keyof ChatOverrides)[]) {
      const value = fields.overrides[field];
      if (value === before[field]) continue;
      if (value === null) resetFields.push(RESET[field]);
      else if (field !== 'nativeWebSearch' || supportsNativeWebSearch(apiType))
        changes[field] = value;
    }
    if (resetFields.length > 0) changes.resetFields = resetFields;
  }
  return Object.keys(changes).length > 0 ? changes : null;
}

/** `list` with the entry `id` one place up (`-1`) or down (`1`). */
export function moved<T extends { id: string }>(
  list: readonly T[],
  id: string,
  by: -1 | 1,
): T[] {
  const next = [...list];
  const from = next.findIndex((one) => one.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= next.length) return next;
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** The catalog fetches its source for up to 30 seconds. */
const REFRESH_TIMEOUT_MS = 60_000;
/** The most the catalog answers at once. */
const CATALOG_PAGE = 200;

/** What the page asks the instance. */
export function providerRequests(instance: Pick<Instance, 'rpc'>) {
  const provider = (method: string, body: Fields, signal?: AbortSignal) =>
    instance.rpc('ProviderService', method, body, signal);
  const model = (method: string, body: Fields) =>
    instance.rpc('ModelService', method, body);
  const catalog = (method: string, body: Fields, signal?: AbortSignal) =>
    instance.rpc('CatalogService', method, body, signal);
  return {
    async list(signal?: AbortSignal): Promise<Provider[]> {
      return readProviders(await provider('ListProviders', {}, signal));
    },
    async create(body: Fields): Promise<void> {
      await provider('CreateProvider', body);
    },
    async update(id: string, changes: Fields): Promise<void> {
      await provider('UpdateProvider', { id, ...changes });
    },
    async remove(id: string): Promise<void> {
      await provider('DeleteProvider', { id });
    },
    async order(providerIds: string[]): Promise<void> {
      await provider('ReorderProviders', { providerIds });
    },
    /** Asks its first chat model something. `error`: the provider's own words,
     * where it gave any. */
    async test(id: string): Promise<{
      ok: boolean;
      milliseconds: number;
      error: string | null;
    }> {
      const answer = await provider('TestProvider', { id });
      if (!record(answer)) throw invalid('result of the test');
      return {
        ok: answer.ok === true,
        milliseconds: number(answer.latencyMs) ?? 0,
        error: textOrNull(answer.error),
      };
    },
    /** What the provider says it has. */
    async remoteModels(
      id: string,
      signal?: AbortSignal,
    ): Promise<ModelChoice[]> {
      return readRemoteModels(
        await provider('ListRemoteModels', { id }, signal),
      );
    },
    async addModel(
      providerId: string,
      choice: ModelChoice,
      kind: ModelKind,
    ): Promise<void> {
      await model('CreateModel', {
        providerId,
        modelId: choice.modelId,
        kind,
        // An entry of the other kind does not describe it.
        ...(choice.catalogRef && choice.kind === kind
          ? { catalogRef: choice.catalogRef }
          : {}),
      });
    },
    async updateModel(id: string, changes: Fields): Promise<void> {
      await model('UpdateModel', { id, ...changes });
    },
    async removeModel(id: string): Promise<void> {
      await model('DeleteModel', { id });
    },
    async orderModels(providerId: string, modelIds: string[]): Promise<void> {
      await model('ReorderModels', { providerId, modelIds });
    },
    async presets(signal?: AbortSignal): Promise<ProviderPreset[]> {
      return readPresets(await catalog('ListCatalogProviders', {}, signal));
    },
    /** `providerId: null`: of every provider; `kind: null`: both kinds. */
    async searchCatalog(
      providerId: string | null,
      kind: ModelKind | null,
      query: string,
      limit: number,
      signal?: AbortSignal,
    ): Promise<{ models: ModelChoice[]; total: number }> {
      return readCatalogModels(
        await catalog(
          'ListCatalogModels',
          {
            ...(providerId ? { providerId } : {}),
            ...(kind ? { kind } : {}),
            ...(query ? { query } : {}),
            limit,
          },
          signal,
        ),
      );
    },
    /** The models a new provider starts with, with what the catalog says of
     * them. */
    async recommended(
      preset: ProviderPreset,
      signal?: AbortSignal,
    ): Promise<ModelChoice[]> {
      const { models } = await this.searchCatalog(
        preset.id,
        null,
        '',
        CATALOG_PAGE,
        signal,
      );
      return recommendedModels(preset, models);
    },
    /** The entry a model takes its details from; `null` when the catalog has it
     * no more. */
    async catalogEntry(
      ref: string,
      signal?: AbortSignal,
    ): Promise<ModelChoice | null> {
      const providerId = catalogProviderOf(ref);
      if (!providerId) return null;
      const { models } = await this.searchCatalog(
        providerId,
        null,
        ref.slice(providerId.length + 1),
        CATALOG_PAGE,
        signal,
      );
      return models.find((one) => one.catalogRef === ref) ?? null;
    },
    async catalogStatus(signal?: AbortSignal): Promise<CatalogStatus> {
      return readCatalogStatus(await catalog('GetCatalogStatus', {}, signal));
    },
    /** Looks for a newer catalog and waits for the result. */
    async refreshCatalog(): Promise<{
      outcome: 'updated' | 'unchanged' | 'failed';
      status: CatalogStatus;
    }> {
      const answer = await instance.rpc(
        'CatalogService',
        'RefreshCatalog',
        {},
        undefined,
        REFRESH_TIMEOUT_MS,
      );
      const outcome = record(answer) ? answer.outcome : null;
      return {
        outcome:
          outcome === 'updated' || outcome === 'unchanged' ? outcome : 'failed',
        status: readCatalogStatus(answer),
      };
    },
    /** `sourceUrl: ''`: the default one. */
    async setCatalog(
      change: { autoUpdate: boolean } | { sourceUrl: string },
    ): Promise<CatalogStatus> {
      return readCatalogStatus(
        await catalog(
          'UpdateCatalogSettings',
          'autoUpdate' in change
            ? { autoUpdate: change.autoUpdate }
            : change.sourceUrl
              ? { sourceUrl: change.sourceUrl }
              : { clearSourceUrl: true },
        ),
      );
    },
    async appDefaults(signal?: AbortSignal): Promise<AppDefaults> {
      return readAppDefaults(
        await instance.rpc('AppService', 'GetAppAiDefaults', {}, signal),
      );
    },
    /** `null`: the first model of the kind. */
    async setAppDefault(kind: ModelKind, model: string | null): Promise<void> {
      const field = kind === 'chat' ? 'ChatModel' : 'ImageModel';
      await instance.rpc(
        'AppService',
        'SetAppAiDefaults',
        model === null
          ? { [`clear${field}`]: true }
          : { [`${kind}Model`]: model },
      );
    },
    /** Ids to try as an image model of a provider. */
    async imageModelIds(
      providerId: string,
      signal?: AbortSignal,
    ): Promise<string[]> {
      const answer = await instance.rpc(
        'ImageService',
        'ListImageModels',
        { limit: 1 },
        signal,
      );
      if (!record(answer)) throw invalid('image models');
      return texts(
        entries(answer.providers).find((one) => one.id === providerId)
          ?.suggestedModels,
      );
    },
  };
}

export type ProviderRequests = ReturnType<typeof providerRequests>;

/** The models a preset starts with: by their ids alone until the catalog is
 * read (`known`). */
export function recommendedModels(
  preset: ProviderPreset,
  known: readonly ModelChoice[] = [],
): ModelChoice[] {
  return preset.recommended.map(
    (modelId) =>
      known.find((one) => one.modelId === modelId) ?? {
        modelId,
        name: modelId,
        kind: 'chat',
        catalogRef: `${preset.id}/${modelId}`,
        limits: {},
      },
  );
}
