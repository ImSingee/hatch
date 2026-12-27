/** The model picked in a browser is the one both web UIs start with: each
 * reads what the other kept. */
import { expect, it, vi } from 'vitest';
import {
  LAST_SELECTED_MODEL_STORAGE_KEY,
  readRememberedModel,
} from '../app/core/remembered-model';
import { browserPick, searchModels } from '../app/screens/models-state';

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

it('finds a model by words of its name, provider and id, in any order', () => {
  const models = [
    {
      providerId: 'p1',
      providerName: 'Open Lab',
      modelId: 'sprout-5',
      name: 'Sprout',
    },
    {
      providerId: 'p2',
      providerName: 'Garden AI',
      modelId: 'sprout',
      name: 'Sprout Mini',
    },
  ].map((model) => ({
    ...model,
    thinkingLevels: [],
    defaultThinkingLevel: null,
  }));
  const found = (query: string) =>
    searchModels(models, query).map((model) => model.providerId);
  expect(found('  ')).toEqual(['p1', 'p2']);
  expect(found('sprout')).toEqual(['p1', 'p2']);
  expect(found('mini garden')).toEqual(['p2']);
  expect(found('LAB sprout-5')).toEqual(['p1']);
  expect(found('garden lab')).toEqual([]);
});
