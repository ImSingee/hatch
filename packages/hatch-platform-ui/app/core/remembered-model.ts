/**
 * The model last picked in a browser, which new chats start with: as both web
 * UIs keep it in `localStorage`, so that a switch between them keeps it.
 */
import { readThinkingLevel, record } from './types';
import type { ThinkingLevel } from './types';

export const LAST_SELECTED_MODEL_STORAGE_KEY =
  'hatch.agent.last-selected-model';

/** `value` is `<provider id>:<model id>`; a `null` level means the model's
 * default one. */
export type RememberedModel = {
  value: string;
  thinkingLevel: ThinkingLevel | null;
};

/**
 * Reads `{ value, thinkingLevel }`, and the bare model value older versions
 * stored, which then uses the model's default thinking level.
 */
export function readRememberedModel(
  raw: string | null | undefined,
): RememberedModel | undefined {
  if (!raw) return undefined;
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof stored === 'string') stored = { value: stored };
  if (!record(stored) || typeof stored.value !== 'string' || !stored.value)
    return undefined;
  return {
    value: stored.value,
    thinkingLevel: readThinkingLevel(stored.thinkingLevel) ?? null,
  };
}

/**
 * Decode a model value. Provider ids are ULIDs (never contain a colon), but
 * model ids legitimately do — e.g. Bedrock-style ids ending in `:0` — so
 * split only on the first separator and keep the remainder intact instead of
 * `split(':')` which would truncate them.
 */
export function splitModelValue(
  value: string,
): { providerId: string; modelId: string } | null {
  const sep = value.indexOf(':');
  if (sep <= 0) return null;
  const providerId = value.slice(0, sep);
  const modelId = value.slice(sep + 1);
  if (!providerId || !modelId) return null;
  return { providerId, modelId };
}
