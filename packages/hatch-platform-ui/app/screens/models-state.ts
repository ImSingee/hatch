/**
 * The models a message can use: the instance's catalog, and the model the
 * user last picked on this device, which new chats start with (as the Web
 * remembers it per browser; there is no account-wide choice).
 */
import { Storage, computed, signal, untracked } from 'nsh';
import type { Instance } from '../core/instance';
import { sharedWhileRunning } from '../core/promises';
import type {
  ModelCatalog,
  ModelChoice,
  ModelSelection,
  ThinkingLevel,
} from '../core/types';
import { offered, readThinkingLevel, record } from '../core/types';
import {
  LAST_SELECTED_MODEL_STORAGE_KEY,
  readRememberedModel,
  splitModelValue,
} from '../core/remembered-model';
import type { RememberedModel } from '../core/remembered-model';
import type { Browser } from '../core/browser';

export const sameModel = (
  a: ModelSelection | ModelChoice | null | undefined,
  b: ModelSelection | ModelChoice | null | undefined,
) =>
  Boolean(a && b && a.providerId === b.providerId && a.modelId === b.modelId);

/** The level a message runs with: the chosen one while its model offers it,
 * else the model's default, as on the Web (`resolveEffectiveModel`); `null`
 * for a model that does not reason. */
export function levelOf(
  model: ModelChoice | undefined,
  chosen: ThinkingLevel | null | undefined,
): ThinkingLevel | null {
  if (!model) return null;
  return chosen && model.thinkingLevels.includes(chosen)
    ? chosen
    : model.defaultThinkingLevel;
}

/** The models whose name, provider or id holds every word of `query`. */
export function searchModels(
  models: readonly ModelChoice[],
  query: string,
): readonly ModelChoice[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return models;
  return models.filter(({ name, providerName, modelId }) => {
    const text = `${providerName} ${name} ${modelId}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Where the model the user picked is kept. */
export type PickedModel = {
  read: () => Promise<ModelSelection | null>;
  write: (model: ModelSelection) => void;
};

/** In an app: per instance and user. */
export function devicePick(origin: string, userId: string): PickedModel {
  const key = `hatch.platform-ui.model:${origin}:${userId}`;
  return {
    read: () => Storage.getItem(key).then(readPickedModel),
    write: (model) =>
      void Storage.setItem(key, JSON.stringify(model)).catch(() => undefined),
  };
}

/** In a browser: the entry the React UI reads and writes. */
export function browserPick(
  storage: Pick<Browser, 'read' | 'write'>,
): PickedModel {
  return {
    async read() {
      const stored = readRememberedModel(
        storage.read(LAST_SELECTED_MODEL_STORAGE_KEY),
      );
      const model = stored && splitModelValue(stored.value);
      if (!model) return null;
      const { thinkingLevel } = stored;
      return thinkingLevel ? { ...model, thinkingLevel } : model;
    },
    write({ providerId, modelId, thinkingLevel }) {
      storage.write(
        LAST_SELECTED_MODEL_STORAGE_KEY,
        JSON.stringify({
          value: `${providerId}:${modelId}`,
          thinkingLevel: thinkingLevel ?? null,
        } satisfies RememberedModel),
      );
    },
  };
}

/** A remembered pick as storage holds it; anything else reads as none. */
export function readPickedModel(text: string | null): ModelSelection | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (
      !record(value) ||
      typeof value.providerId !== 'string' ||
      typeof value.modelId !== 'string' ||
      !value.providerId ||
      !value.modelId
    )
      return null;
    const { providerId, modelId } = value;
    const thinkingLevel = readThinkingLevel(value.thinkingLevel);
    return thinkingLevel
      ? { providerId, modelId, thinkingLevel }
      : { providerId, modelId };
  } catch {
    return null;
  }
}

export function createModels(instance: Instance, storage: PickedModel) {
  const catalog = signal<ModelCatalog | null>(null);
  const picked = signal<ModelSelection | null>(null);
  const read = storage
    .read()
    .then((stored) => {
      // A pick made before storage answered wins.
      if (untracked(picked) === null) picked.set(stored);
    })
    .catch(() => undefined);

  /** The catalog read now: a model added or removed since shows. */
  const load = sharedWhileRunning(async () => {
    const next = await instance.modelCatalog();
    catalog.set(next);
    return next;
  });

  /** What a new chat starts with: the pick remembered on this device while
   * the instance still offers it, else the instance's default. `null` where
   * the catalog is not read yet, or holds none. */
  const ofNewChat = computed<ModelSelection | null>(() => {
    const current = catalog();
    const remembered = picked();
    return remembered &&
      current?.models.some((model) => sameModel(model, remembered))
      ? offered(remembered, current.models)
      : (current?.defaultModel ?? null);
  });

  return {
    /** The catalog as last read; `null` before the first read answers. */
    catalog,
    load,
    /** The instance's default, for a chat without a model of its own. */
    async defaultModel(): Promise<ModelSelection | null> {
      return (await load()).defaultModel;
    },
    ofNewChat,
    /** The same, from the catalog read now. */
    async forNewChat(): Promise<ModelSelection | null> {
      await Promise.all([load(), read]);
      return untracked(ofNewChat);
    },
    /** The user picked a model: new chats start with it. */
    remember(model: ModelSelection) {
      picked.set(model);
      storage.write(model);
    },
  };
}

export type Models = ReturnType<typeof createModels>;
