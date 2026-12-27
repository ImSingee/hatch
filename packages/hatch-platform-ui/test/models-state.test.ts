/** The model picked in a browser is the one both web UIs start with: each
 * reads what the other kept. */
import { expect, it, vi } from 'vitest';
import {
  LAST_SELECTED_MODEL_STORAGE_KEY,
  readRememberedModel,
} from '../app/core/remembered-model';
import { browserPick } from '../app/screens/models-state';

vi.mock('nsh', () => ({ Storage: {}, signal: () => () => null }));

it('shares the picked model with the React UI', async () => {
  const stored = new Map<string, string>();
  const picked = browserPick({
    read: (key) => stored.get(key) ?? null,
    write: (key, value) => void stored.set(key, value),
  });
  expect(await picked.read()).toBeNull();

  // A model id may hold colons.
  const model = { providerId: 'p1', modelId: 'acme.m1:0' };
  picked.write({ ...model, thinkingLevel: 'high' });
  // As `useLastSelectedModel` reads it.
  expect(
    readRememberedModel(stored.get(LAST_SELECTED_MODEL_STORAGE_KEY)),
  ).toEqual({ value: 'p1:acme.m1:0', thinkingLevel: 'high' });
  expect(await picked.read()).toEqual({ ...model, thinkingLevel: 'high' });

  // The React UI's word for the model's own level, and its older entries.
  for (const entry of [
    { value: 'p1:acme.m1:0', thinkingLevel: null },
    'p1:acme.m1:0',
  ]) {
    stored.set(LAST_SELECTED_MODEL_STORAGE_KEY, JSON.stringify(entry));
    expect(await picked.read()).toEqual(model);
  }
});
