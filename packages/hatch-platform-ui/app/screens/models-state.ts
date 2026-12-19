/**
 * The models a message can use: the instance's catalog, and the model the
 * user last picked on this device, which new chats start with (as the Web
 * remembers it per browser; there is no account-wide choice).
 */
import { Storage, signal, untracked } from 'nsh';
import type { Instance } from '../core/instance';
import { sharedWhileRunning } from '../core/promises';
import type { ModelCatalog, ModelSelection } from '../core/types';
import { record } from '../core/types';

export const sameModel = (
  a: ModelSelection | null | undefined,
  b: ModelSelection | null | undefined,
) =>
  Boolean(a && b && a.providerId === b.providerId && a.modelId === b.modelId);

/** Where the picked model is kept: per instance and user. */
export function pickedModelKey(origin: string, userId: string): string {
  return `hatch.platform-ui.model:${origin}:${userId}`;
}

/** A remembered pick as storage holds it; anything else reads as none. */
export function readPickedModel(text: string | null): ModelSelection | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return record(value) &&
      typeof value.providerId === 'string' &&
      typeof value.modelId === 'string' &&
      value.providerId &&
      value.modelId
      ? { providerId: value.providerId, modelId: value.modelId }
      : null;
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
        ? remembered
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
