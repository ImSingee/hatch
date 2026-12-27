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

  it('sends a key with the endpoint it was typed for', () => {
    // Someone else may have moved the provider since the form was opened.
    expect(providerChanges(provider, { ...fields, apiKey: 'sk-new' })).toEqual({
      apiKey: 'sk-new',
      apiType: 'openai-responses',
      baseUrl: 'https://router.example/v1',
    });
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
    expect(modelChanges(model, now, 'openai-responses')).toBeNull();
  });

  it('sets some values and resets others', () => {
    const changed = {
      ...now,
      overrides: {
        reasoning: null,
        nativeWebSearch: true,
        contextWindow: 2000,
        maxTokens: null,
      },
    };
    expect(modelChanges(model, changed, 'openai-responses')).toEqual({
      contextWindow: 2000,
      nativeWebSearch: true,
      resetFields: ['reasoning'],
    });
    // This API type has no web search of its own, and the instance refuses it.
    expect(modelChanges(model, changed, 'openai-completions')).toEqual({
      contextWindow: 2000,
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
      ),
    ).toEqual({ kind: 'image', description: 'Drafts' });
  });

  it('leaves a name that is not typed to the instance', () => {
    const change = (part: Partial<typeof now>) =>
      modelChanges(model, { ...now, name: ' ', ...part }, 'openai-responses');
    // Not the name of what the model was.
    expect(change({ modelId: 'gpt-b' })).toEqual({
      modelId: 'gpt-b',
      name: '',
    });
    expect(change({ kind: 'image', catalog: picture })).toEqual({
      kind: 'image',
      name: '',
      catalogRef: 'openrouter/paint-1',
    });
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
