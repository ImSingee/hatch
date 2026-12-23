/**
 * The models a message can use: the instance's catalog, and the model the
 * user last picked on this device, which new chats start with (as the Web
 * remembers it per browser; there is no account-wide choice).
 */
import { Storage, signal, untracked } from 'nsh';
import type { Instance } from '../core/instance';
import { sharedWhileRunning } from '../core/promises';
import type {
  ModelCatalog,
  ModelChoice,
  ModelSelection,
  ThinkingLevel,
} from '../core/types';
import { offered, readThinkingLevel, record } from '../core/types';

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

/** Where the picked model is kept: per instance and user. */
export function pickedModelKey(origin: string, userId: string): string {
  return `hatch.platform-ui.model:${origin}:${userId}`;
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

export function createModels(instance: Instance, storageKey: string) {
  const catalog = signal<ModelCatalog | null>(null);
  const picked = signal<ModelSelection | null>(null);
  const read = Storage.getItem(storageKey)
    .then((text) => {
      // A pick made before storage answered wins.
      if (untracked(picked) === null) picked.set(readPickedModel(text));
    })
    .catch(() => undefined);

  /** The catalog read now: a model added or removed since shows. */
  const load = sharedWhileRunning(async () => {
    const next = await instance.modelCatalog();
    catalog.set(next);
    return next;
  });

  return {
    /** The catalog as last read; `null` before the first read answers. */
    catalog,
    load,
    /** The instance's default, for a chat without a model of its own. */
    async defaultModel(): Promise<ModelSelection | null> {
      return (await load()).defaultModel;
    },
    /** What a new chat starts with: the pick remembered on this device
     * while the instance still offers it, else the instance's default. */
    async forNewChat(): Promise<ModelSelection | null> {
      const [current] = await Promise.all([load(), read]);
      const remembered = untracked(picked);
      return remembered &&
        current.models.some((model) => sameModel(model, remembered))
        ? offered(remembered, current.models)
        : current.defaultModel;
    },
    /** The user picked a model: new chats start with it. */
    remember(model: ModelSelection) {
      picked.set(model);
      Storage.setItem(storageKey, JSON.stringify(model)).catch(() => undefined);
    },
  };
}

export type Models = ReturnType<typeof createModels>;
