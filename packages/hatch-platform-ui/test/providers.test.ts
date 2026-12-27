/**
 * What the AI providers page sends. The instance refuses an empty key, a field
 * that is set and reset at once, and a picture's model where the API type
 * cannot make pictures; and it keeps what a change does not name.
 */
import { describe, expect, it } from 'vitest';
import {
  modelChanges,
  modelFields,
  moved,
  newProvider,
  providerChanges,
  providerRequests,
  readProviders,
} from '../app/core/providers';
import type { ModelChoice, Provider } from '../app/core/providers';

const [provider] = readProviders({
  providers: [
    {
      id: 'p1',
      name: 'Router',
      apiType: 'openai-responses',
      baseUrl: 'https://router.example/v1',
      enabled: true,
      catalogProviderId: 'openrouter',
      hasApiKey: true,
      canGenerateImages: true,
      models: [
        {
          id: 'm1',
          modelId: 'gpt-a',
          name: 'GPT A',
          kind: 'chat',
          catalogRef: 'openrouter/openai/gpt-a',
          inCatalog: true,
          chat: {
            contextWindow: 1000,
            contextWindowOverride: 1000,
            reasoningOverride: false,
          },
        },
      ],
    },
  ],
}) as [Provider];
const [model] = provider.models;

const fields = {
  name: provider.name,
  apiType: provider.apiType,
  baseUrl: provider.baseUrl,
  apiKey: '',
  catalogProviderId: provider.catalogProviderId,
};
const picture: ModelChoice = {
  modelId: 'paint-1',
  name: 'Paint',
  kind: 'image',
  catalogRef: 'openrouter/paint-1',
  limits: {},
};

describe('a change of a provider', () => {
  it('is nothing while the fields say what it has', () => {
    expect(
      providerChanges(provider, {
        ...fields,
        name: ' Router ',
        baseUrl: 'https://router.example/v1/',
        apiKey: '  ',
      }),
    ).toBeNull();
  });

  it('names only what was changed', () => {
    expect(
      providerChanges(provider, { ...fields, catalogProviderId: null }),
    ).toEqual({ clearCatalogProvider: true });
  });
});

describe('a new provider', () => {
  it('adds the models it starts with by itself, none, or the chosen ones', () => {
    const made = { ...fields, apiKey: 'sk' };
    expect(newProvider(made, null)).not.toHaveProperty('models');
    expect(newProvider(made, null)).not.toHaveProperty('noModels');
    expect(newProvider(made, [])).toMatchObject({ noModels: true });
    expect(newProvider(made, [picture]).models).toEqual([
      { modelId: 'paint-1', kind: 'image' },
    ]);
    expect(
      newProvider({ ...made, apiType: 'anthropic-messages' }, [picture]).models,
    ).toEqual([{ modelId: 'paint-1', kind: 'chat' }]);
  });
});

describe('a change of a model', () => {
  const now = modelFields(model);

  it('is nothing while the fields say what it has', () => {
    expect(modelChanges(model, now, 'openai-responses', 'GPT A')).toBeNull();
  });

  it('sets some values and resets others', () => {
    expect(
      modelChanges(
        model,
        {
          ...now,
          overrides: {
            reasoning: null,
            nativeWebSearch: true,
            contextWindow: 2000,
            maxTokens: null,
          },
        },
        'openai-responses',
        null,
      ),
    ).toEqual({
      contextWindow: 2000,
      nativeWebSearch: true,
      resetFields: ['reasoning'],
    });
  });

  it('leaves the chat settings out for a model of pictures', () => {
    expect(
      modelChanges(
        model,
        {
          ...now,
          kind: 'image',
          description: 'Drafts',
          overrides: { ...now.overrides, contextWindow: null },
        },
        'openai-responses',
        null,
      ),
    ).toEqual({ kind: 'image', description: 'Drafts' });
  });

  it('takes the name of the entry when none is typed', () => {
    const blank = { ...now, name: ' ' };
    const change = (catalog: ModelChoice | null | undefined) =>
      modelChanges(
        model,
        { ...blank, catalog },
        'openai-responses',
        'GPT A (new)',
      );
    expect(change(undefined)).toEqual({ name: 'GPT A (new)' });
    expect(change(picture)).toEqual({
      name: 'Paint',
      catalogRef: 'openrouter/paint-1',
    });
    expect(change(null)).toEqual({ name: 'gpt-a', noCatalog: true });
  });
});

it('finds the entry of a model whose id has slashes', async () => {
  const asked: unknown[] = [];
  const requests = providerRequests({
    rpc: async (_service: string, _method: string, body: unknown) => {
      asked.push(body);
      return {
        models: [
          { ref: 'openrouter/openai/gpt-a-mini', modelId: 'openai/gpt-a-mini' },
          { ref: 'openrouter/openai/gpt-a', modelId: 'openai/gpt-a' },
        ],
      };
    },
  });
  await expect(
    requests.catalogEntry('openrouter/openai/gpt-a'),
  ).resolves.toMatchObject({ modelId: 'openai/gpt-a' });
  expect(asked).toEqual([
    { providerId: 'openrouter', query: 'openai/gpt-a', limit: 200 },
  ]);
});

it('moves an entry by one place and not past the ends', () => {
  const ids = (list: { id: string }[]) => list.map((one) => one.id).join('');
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  expect(ids(moved(list, 'c', -1))).toBe('acb');
  expect(ids(moved(list, 'a', -1))).toBe('abc');
  expect(ids(moved(list, 'c', 1))).toBe('abc');
});
