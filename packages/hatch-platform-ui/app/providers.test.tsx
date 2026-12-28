/**
 * The AI providers page of the settings (`main.tsx`) on a host that plays the
 * contract and an instance stubbed here. What is asked of the instance is the
 * point: a change sends what was changed and nothing else, a key is asked for
 * again where the instance would refuse, and moves that follow one another do
 * not overwrite each other.
 */
import { expect, open, test } from 'nsh/test';
import type { App, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

type Json = Record<string, unknown>;

const chat = (id: string, modelId: string, name: string, rest: Json = {}) => ({
  id,
  modelId,
  name,
  kind: 'chat',
  enabled: true,
  catalogRef: `openrouter/openai/${modelId}`,
  inCatalog: true,
  chat: { contextWindow: 400_000 },
  ...rest,
});

function instance() {
  const calls: { method: string; body: Json }[] = [];
  const state = {
    /** What a method answers instead; a promise holds the answer back. */
    says: new Map<string, () => StubResponse | Promise<StubResponse>>(),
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
          chat('m1', 'gpt-a', 'GPT A'),
          chat('m2', 'gpt-b', 'GPT B', {
            chat: {
              contextWindow: 90_000,
              contextWindowOverride: 90_000,
              reasoningOverride: false,
              overridden: ['context_window', 'reasoning'],
            },
          }),
          chat('m3', 'gpt-c', 'GPT C'),
        ],
      },
      {
        id: 'p2',
        name: 'Keyless',
        apiType: 'anthropic-messages',
        baseUrl: 'https://keyless.example',
        models: [],
      },
    ] as Json[],
    defaults: {
      chat: {
        source: 'first-available',
        model: { id: 'm1', name: 'GPT A', providerName: 'Router' },
      },
      image: {},
      chatModels: [
        { id: 'm1', name: 'GPT A', providerName: 'Router' },
        { id: 'm3', name: 'GPT C', providerName: 'Router' },
      ],
    } as Json,
  };
  const answer = (method: string, body: Json): Json => {
    switch (method) {
      case 'GetCurrentUser':
        return { user: { id: 'u1', name: 'Avery' } };
      case 'ListProviders':
        return { providers: state.providers };
      case 'GetAppAiDefaults':
        return { defaults: state.defaults };
      case 'GetCatalogStatus':
        return {
          status: {
            modelCount: 1200,
            generatedAt: '2026-12-01T00:00:00Z',
            autoUpdate: true,
          },
        };
      case 'ListCatalogProviders':
        return {
          providers: [
            {
              id: 'openrouter',
              name: 'OpenRouter',
              apiType: 'openai-completions',
              baseUrl: 'https://openrouter.ai/api/v1',
            },
            {
              id: 'anthropic',
              name: 'Anthropic',
              apiType: 'anthropic-messages',
              baseUrl: 'https://api.anthropic.com',
              recommendedModels: ['claude-one', 'claude-two'],
            },
          ],
        };
      case 'ListCatalogModels':
        if (body.providerId === 'anthropic')
          return {
            total: 1,
            models: [
              {
                ref: 'anthropic/claude-one',
                modelId: 'claude-one',
                name: 'Claude One',
                kind: 'chat',
                contextWindow: 200_000,
              },
            ],
          };
        return {
          total: 1,
          models: [
            {
              ref: 'openrouter/openai/gpt-b',
              modelId: 'openai/gpt-b',
              name: 'OpenAI: GPT B',
              kind: 'chat',
              reasoning: true,
              contextWindow: 400_000,
              maxTokens: 64_000,
            },
          ],
        };
      default:
        return {};
    }
  };
  const network = {
    [`POST ${ORIGIN}/*`]: async (
      request: StubRequest,
    ): Promise<StubResponse> => {
      const method = /\.v1\.\w+\/(\w+)$/.exec(request.url)?.[1] ?? '';
      const body = JSON.parse(request.body ?? '{}') as Json;
      calls.push({ method, body });
      const said = state.says.get(method);
      return said
        ? await said()
        : { body: answer(method, body) as StubResponse['body'] };
    },
    [`GET ${ORIGIN}/*`]: { status: 404, body: '' },
  };
  const asked = (method: string) =>
    calls.filter((call) => call.method === method).map((call) => call.body);
  return { state, network, asked };
}

async function openProviders(
  server: ReturnType<typeof instance>,
): Promise<App> {
  const app = await open('./main.tsx', {
    platform: 'android',
    width: 412,
    height: 4000,
    network: server.network,
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '2.4.0', platform: 'android' },
          capabilities: ['url.open', 'links', 'commands', 'theme'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery', email: null },
        },
        'hatch.host.theme.changed': null,
      },
    },
  });
  await app.waitFor('label:Me');
  await app.host.send('hatch.host.link.open', { path: '/settings/providers' });
  await app.waitFor('text:Router');
  return app;
}

/** Opens the menu of a provider or a model and chooses from it. */
async function choose(app: App, name: string, action: string) {
  await app.press(`label:Actions for ${name}`);
  await app.press(`text:${action}`);
  // It leaves before anything under it can be pressed.
  await app.waitUntil(() => !app.shows('text:Move down'));
}

/** Types over what a field holds. */
async function fill(app: App, label: string, value: string) {
  await app.clear(`label:${label}`);
  if (value) await app.type(`label:${label}`, value);
}

test('sends moves that follow one another as one order, the last one', async () => {
  const server = instance();
  const app = await openProviders(server);
  let answer: () => void = () => undefined;
  server.state.says.set(
    'ReorderModels',
    () =>
      new Promise((resolve) => {
        answer = () => resolve({ body: {} });
      }),
  );
  await choose(app, 'GPT C', 'Move up');
  await app.waitUntil(() => server.asked('ReorderModels').length === 1);
  // Both while the first one is on its way.
  await choose(app, 'GPT C', 'Move up');
  await choose(app, 'GPT A', 'Move down');
  answer();
  await app.waitUntil(() => server.asked('ReorderModels').length === 2);
  answer();
  expect(server.asked('ReorderModels')).toEqual([
    { providerId: 'p1', modelIds: ['m1', 'm3', 'm2'] },
    { providerId: 'p1', modelIds: ['m3', 'm2', 'm1'] },
  ]);
});

test('shows a switch as it was when the instance refuses it', async () => {
  const server = instance();
  const app = await openProviders(server);
  server.state.says.set('UpdateModel', () => ({
    status: 500,
    body: { code: 'internal' },
  }));
  // Nor does the read after it get through.
  server.state.says.set('ListProviders', () => ({ status: 503, body: '' }));
  expect(app.accessibility('label:Use GPT A')?.checked).toBe('true');
  await app.press('label:Use GPT A');
  await app.waitFor('text:Could not change GPT A');
  expect(server.asked('UpdateModel')).toEqual([{ id: 'm1', enabled: false }]);
  expect(app.accessibility('label:Use GPT A')?.checked).toBe('true');
});

test('shows the order the instance has when it refuses a move', async () => {
  const server = instance();
  const app = await openProviders(server);
  const refused = { status: 500, body: { code: 'internal' } };
  server.state.says.set('ReorderModels', () => refused);
  server.state.says.set('ListProviders', () => refused);
  await choose(app, 'GPT C', 'Move up');
  await app.waitFor('text:Could not change the order');
  const top = (name: string) => app.layout(`text:${name}`)!.y;
  await app.waitUntil(() => top('GPT C') > top('GPT B'));
});

test('adds a known provider with its key alone, and its models by itself', async () => {
  const server = instance();
  const app = await openProviders(server);
  await app.press('label:Add provider');
  await app.press('text:Anthropic');
  await app.waitFor('text:Claude One');
  await app.type('label:API key', 'sk one');
  await app.press('label:Add provider >> nth=0');
  await app.waitFor('text:A key has no spaces or line breaks.');
  expect(server.asked('CreateProvider')).toEqual([]);
  await fill(app, 'API key', ' sk-one\n');
  await app.press('label:Add provider >> nth=0');
  await app.waitFor('text:Provider added');
  expect(server.asked('CreateProvider')).toEqual([
    {
      catalogProviderId: 'anthropic',
      name: 'Anthropic',
      apiType: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-one',
    },
  ]);
});

test('adds the models that were left when the list was changed', async () => {
  const server = instance();
  const app = await openProviders(server);
  await app.press('label:Add provider');
  await app.press('text:Anthropic');
  await app.waitFor('text:Claude One');
  await app.press('label:Remove Claude One');
  await app.type('label:API key', 'sk-one');
  await app.press('label:Add provider >> nth=0');
  await app.waitFor('text:Provider added');
  expect(server.asked('CreateProvider')[0].models).toEqual([
    { modelId: 'claude-two', kind: 'chat' },
  ]);
});

test('asks for the key again before it goes to another address', async () => {
  const server = instance();
  const app = await openProviders(server);
  await choose(app, 'Router', 'Edit provider');
  await app.waitUntil(() => app.value('label:Name') === 'Router');
  await fill(app, 'Base URL', 'https://other.example/v1/');
  await app.press('label:Save');
  await app.waitFor(
    'text:Enter the key again to change the base URL or the API type.',
  );
  expect(server.asked('UpdateProvider')).toEqual([]);
  await app.type('label:API key', 'sk-two');
  await app.press('label:Save');
  await app.waitFor('text:Provider updated');
  expect(server.asked('UpdateProvider')).toEqual([
    {
      id: 'p1',
      baseUrl: 'https://other.example/v1',
      apiType: 'openai-responses',
      apiKey: 'sk-two',
    },
  ]);
});

test('keeps the form of a provider until its save has ended', async () => {
  const server = instance();
  const app = await openProviders(server);
  let answer: () => void = () => undefined;
  server.state.says.set(
    'UpdateProvider',
    () =>
      new Promise((resolve) => {
        answer = () => resolve({ body: {} });
      }),
  );
  await choose(app, 'Router', 'Edit provider');
  await app.waitUntil(() => app.value('label:Name') === 'Router');
  await fill(app, 'Name', 'Gateway');
  await app.press('label:Save');
  await app.waitUntil(() => server.asked('UpdateProvider').length === 1);
  // What is typed now would go with the window.
  expect(app.enabled('label:Name')).toBe(false);
  // Its end would close the form of another one that was opened meanwhile.
  await expect(app.press('label:Cancel')).rejects.toThrow();
  await app.back().catch(() => undefined);
  expect(app.shows('label:API key')).toBe(true);
  answer();
  await app.waitFor('text:Provider updated');
});

test('takes nothing more while a new provider is sent', async () => {
  const server = instance();
  const app = await openProviders(server);
  let answer: () => void = () => undefined;
  server.state.says.set(
    'CreateProvider',
    () =>
      new Promise((resolve) => {
        answer = () => resolve({ body: {} });
      }),
  );
  await app.press('label:Add provider');
  await app.press('text:Anthropic');
  await app.waitFor('text:Claude One');
  await app.type('label:API key', 'sk-one');
  await app.press('label:Add provider >> nth=0');
  await app.waitUntil(() => server.asked('CreateProvider').length === 1);
  expect(app.enabled('label:API key')).toBe(false);
  expect(app.enabled('label:Remove Claude One')).toBe(false);
  expect(app.enabled('label:Search models')).toBe(false);
  answer();
  await app.waitFor('text:Provider added');
});

test('takes nothing more while a model is sent', async () => {
  const server = instance();
  const app = await openProviders(server);
  let answer: () => void = () => undefined;
  server.state.says.set(
    'UpdateModel',
    () =>
      new Promise((resolve) => {
        answer = () => resolve({ body: {} });
      }),
  );
  await choose(app, 'GPT B', 'Edit model');
  await app.waitFor('text:Catalog: OpenRouter · OpenAI: GPT B');
  await fill(app, 'Display name', 'Second');
  await app.press('label:Save');
  await app.waitUntil(() => server.asked('UpdateModel').length === 1);
  expect(app.enabled('label:Display name')).toBe(false);
  expect(app.enabled('label:Unlink')).toBe(false);
  answer();
  await app.waitFor('text:Model updated');
});

test('edits a model over the values of the entry it is linked to', async () => {
  const server = instance();
  const app = await openProviders(server);
  await choose(app, 'GPT B', 'Edit model');
  // Found by its link, not by what the provider calls the model.
  await app.waitFor('text:Catalog: OpenRouter · OpenAI: GPT B');
  expect(server.asked('ListCatalogModels').at(-1)).toMatchObject({
    providerId: 'openrouter',
    query: 'openai/gpt-b',
  });
  await app.waitFor('text:Catalog: 400,000');
  await app.press('label:Reset to catalog');
  await app.press('label:Save');
  await app.waitFor('text:Model updated');
  expect(server.asked('UpdateModel')).toEqual([
    { id: 'm2', resetFields: ['reasoning', 'context_window'] },
  ]);
});

test('says what a provider answered that would not list its models', async () => {
  const server = instance();
  const app = await openProviders(server);
  server.state.says.set('ListRemoteModels', () => ({
    status: 400,
    body: {
      code: 'invalid_argument',
      details: [
        {
          type: 'hatch.platform.v1.PublicError',
          debug: { code: 'PROVIDER_LIST_REFUSED' },
        },
        {
          type: 'hatch.platform.v1.ProviderListRefused',
          debug: { status: 401, details: 'bad key' },
        },
      ],
    },
  }));
  await app.press('label:Add a model to Router');
  await app.press('label:Fetch from provider');
  await app.waitFor('text:/status 401: bad key/');
  // An id that nothing lists can be added all the same.
  await app.type('label:Search models', 'house-model');
  await app.press('label:Add “house-model” as a custom model');
  await app.waitFor('text:house-model added');
  expect(server.asked('CreateModel')).toEqual([
    { providerId: 'p1', modelId: 'house-model', kind: 'chat' },
  ]);
});

test('links a model to an entry of its kind', async () => {
  const server = instance();
  const app = await openProviders(server);
  await choose(app, 'GPT A', 'Edit model');
  await app.waitFor('label:Change');
  await app.press('label:Change');
  await app.type('label:Search models', 'gpt');
  // Several providers have the same model; the row says whose this is.
  await app.waitFor('text:/^OpenRouter · openai\\/gpt-b/');
  expect(server.asked('ListCatalogModels').at(-1)).toEqual({
    kind: 'chat',
    query: 'gpt',
    limit: 50,
  });
  await app.press('text:/^OpenRouter · openai\\/gpt-b/');
  await app.waitFor('text:Catalog: OpenRouter · OpenAI: GPT B');
  // An entry of a chat model does not fit a picture's.
  await app.press('label:Category');
  await app.press('text:Image');
  await app.press('label:Save');
  await app.waitFor('text:Model updated');
  expect(server.asked('UpdateModel')).toEqual([{ id: 'm1', kind: 'image' }]);
});

test('adds what the provider lists, with what the catalog says of it', async () => {
  const server = instance();
  const app = await openProviders(server);
  server.state.says.set('ListRemoteModels', () => ({
    body: {
      models: [
        { modelId: 'gpt-a' },
        { modelId: 'openai/gpt-b' },
        ...Array.from({ length: 150 }, (_, index) => ({
          modelId: `own-${index}`,
        })),
      ],
    },
  }));
  await app.press('label:Add a model to Router');
  await app.press('label:Fetch from provider');
  await app.waitFor('text:The provider lists 152 models.');
  // The provider has `gpt-a` already.
  await app.waitFor('text:/The first 100 of 151 that match/');
  expect(app.shows('text:own-98')).toBe(true);
  expect(app.shows('text:own-99')).toBe(false);
  await app.press('text:OpenAI: GPT B');
  await app.waitFor('text:OpenAI: GPT B added');
  expect(server.asked('CreateModel')).toEqual([
    {
      providerId: 'p1',
      modelId: 'openai/gpt-b',
      kind: 'chat',
      catalogRef: 'openrouter/openai/gpt-b',
    },
  ]);
});

test('takes up what a check of the catalog brought, also when it found nothing newer', async () => {
  const server = instance();
  const app = await openProviders(server);
  await app.waitFor('label:Check now');
  const reads = () =>
    ['ListProviders', 'ListCatalogProviders'].map(
      (method) => server.asked(method).length,
    );
  const before = reads();
  server.state.says.set('RefreshCatalog', () => ({
    body: {
      outcome: 'unchanged',
      status: { modelCount: 1201, generatedAt: '2026-12-02T00:00:00Z' },
    },
  }));
  await app.press('label:Check now');
  await app.waitUntil(() =>
    reads().every((count, index) => count > before[index]),
  );
});

test('chooses the default model of Apps, which waits for the instance', async () => {
  const server = instance();
  const app = await openProviders(server);
  await app.waitFor('text:/first model \\(GPT A · Router\\)/');
  await app.press('label:Chat model');
  await app.press('text:GPT C · Router');
  await app.waitUntil(() => server.asked('SetAppAiDefaults').length === 1);
  expect(server.asked('SetAppAiDefaults')).toEqual([{ chatModel: 'm3' }]);
});
