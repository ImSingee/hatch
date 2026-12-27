import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { userEvent } from 'vitest/browser';
import type { AppListItem } from '~server/apps';
import { NewChat } from './new-chat';
import { LAST_SELECTED_MODEL_STORAGE_KEY } from '../../../packages/hatch-platform-ui/app/core/remembered-model';

// The model menu links to settings; these tests render without a router.
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({
    to,
    children,
    ...props
  }: { to: string; children?: React.ReactNode } & Record<string, unknown>) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

const fixtures = vi.hoisted(() => ({
  createSession: vi.fn<() => Promise<{ id: string }>>(async () => ({
    id: 'new-session',
  })),
  apps: [] as AppListItem[],
  providers: [
    {
      id: 'provider-a',
      name: 'Provider A',
      enabled: true,
      models: [
        {
          kind: 'chat',
          modelId: 'model-a',
          name: 'Model A',
          enabled: true,
        },
      ],
    },
    {
      id: 'provider-b',
      name: 'Provider B',
      enabled: true,
      models: [
        {
          kind: 'chat',
          modelId: 'model-b',
          name: 'Model B',
          enabled: true,
        },
      ],
    },
  ],
}));

vi.mock('~queries/agent', async () => {
  const { choicesFrom } = await import('./model-choices.fixture');
  return {
    agentModelChoicesQueryOptions: {
      queryKey: ['test-agent-model-choices'],
      queryFn: async () => choicesFrom(fixtures.providers),
    },
    sessionsQueryOptions: {
      queryKey: ['test-agent-sessions'],
      queryFn: async () => [],
    },
  };
});

vi.mock('~queries/apps', () => ({
  appsQueryOptions: {
    queryKey: ['test-apps'],
    queryFn: async () => fixtures.apps,
  },
}));

vi.mock('./new-chat-api', () => ({
  createEmptyAgentSession: fixtures.createSession,
}));

beforeEach(() => {
  fixtures.createSession.mockClear();
  fixtures.apps = [];
  localStorage.removeItem(LAST_SELECTED_MODEL_STORAGE_KEY);
});

afterEach(() => {
  localStorage.removeItem(LAST_SELECTED_MODEL_STORAGE_KEY);
  vi.unstubAllGlobals();
});

test('records an explicit model choice before the model is used', async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <MantineProvider>
        <NewChat onStart={vi.fn<(sessionId: string) => void>()} />
      </MantineProvider>
    </QueryClientProvider>,
  );

  await screen.getByRole('button', { name: 'Model A' }).click();
  await screen.getByRole('menuitem', { name: 'Model B' }).click();

  expect(
    JSON.parse(localStorage.getItem(LAST_SELECTED_MODEL_STORAGE_KEY)!),
  ).toEqual({ value: 'provider-b:model-b', thinkingLevel: 'off' });
  expect(fixtures.createSession).not.toHaveBeenCalled();
});

test('defaults a new chat to the last selected available model', async () => {
  localStorage.setItem(
    LAST_SELECTED_MODEL_STORAGE_KEY,
    JSON.stringify('provider-b:model-b'),
  );
  let runBody: Record<string, unknown> | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      if (String(input) !== '/api/agent/runs') {
        throw new Error(`Unexpected fetch: ${String(input)}`);
      }
      runBody = JSON.parse(String(init?.body));
      return Response.json({ runId: 'new-run' });
    }),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <MantineProvider>
        <NewChat onStart={vi.fn<(sessionId: string) => void>()} />
      </MantineProvider>
    </QueryClientProvider>,
  );

  await expect
    .element(screen.getByRole('button', { name: 'Model B' }))
    .toBeVisible();
  await screen
    .getByPlaceholder('Describe the app you want to build…')
    .fill('Use my default model');
  await screen.getByRole('button', { name: 'Send' }).click();

  await vi.waitFor(() => expect(runBody).toBeDefined());
  expect(runBody).toMatchObject({
    providerId: 'provider-b',
    modelId: 'model-b',
  });
});

test('prefills an app mention and sends it as structured content', async () => {
  fixtures.apps = [
    {
      id: 'app-1',
      slug: 'budget-buddy',
      name: 'Budget Buddy',
      description: null,
      status: 'deployed',
      capabilities: null,
      createdAt: '2026-11-20T08:00:00.000Z',
      updatedAt: '2026-11-20T08:00:00.000Z',
    },
  ];
  let runBody: Record<string, unknown> | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      if (String(input) !== '/api/agent/runs') {
        throw new Error(`Unexpected fetch: ${String(input)}`);
      }
      runBody = JSON.parse(String(init?.body));
      return Response.json({ runId: 'new-run' });
    }),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(['test-apps'], fixtures.apps);
  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <MantineProvider>
        <NewChat
          initialAppId="app-1"
          onStart={vi.fn<(sessionId: string) => void>()}
        />
      </MantineProvider>
    </QueryClientProvider>,
  );
  const composer = screen.getByPlaceholder(
    'Describe the app you want to build…',
  );
  await expect.element(composer).toHaveTextContent('@Budget Buddy');
  await expect
    .element(screen.getByRole('button', { name: 'Model A' }))
    .toBeVisible();

  await userEvent.keyboard('Rename it');
  await screen.getByRole('button', { name: 'Send' }).click();

  await vi.waitFor(() => expect(runBody).toBeDefined());
  expect(runBody).toMatchObject({
    content: [
      {
        type: 'app',
        id: 'app-1',
        name: 'Budget Buddy',
        slug: 'budget-buddy',
      },
      { type: 'text', text: ' Rename it' },
    ],
  });
});

test('clears an accepted draft after disabling the composer during start', async () => {
  let finishStart: ((response: Response) => void) | undefined;
  const startResponse = new Promise<Response>((resolve) => {
    finishStart = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      if (String(input) !== '/api/agent/runs') {
        throw new Error(`Unexpected fetch: ${String(input)}`);
      }
      return startResponse;
    }),
  );
  const onStart = vi.fn<(sessionId: string) => void>();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <MantineProvider>
        <NewChat onStart={onStart} />
      </MantineProvider>
    </QueryClientProvider>,
  );
  const composer = screen.getByPlaceholder(
    'Describe the app you want to build…',
  );
  await composer.fill('Build a calendar');

  await screen.getByRole('button', { name: 'Send' }).click();
  await expect.element(composer).toHaveAttribute('contenteditable', 'false');

  finishStart?.(Response.json({ runId: 'new-run' }));
  await vi.waitFor(() => expect(onStart).toHaveBeenCalledWith('new-session'));
  await expect.element(composer).toHaveTextContent('');
});

test('reuses its unbound session when the first run start fails', async () => {
  let runAttempts = 0;
  let rejectFirstStart: (() => void) | undefined;
  const firstStart = new Promise<Response>((resolve) => {
    rejectFirstStart = () =>
      resolve(
        new Response('The selected Agent model is unavailable.', {
          status: 409,
        }),
      );
  });
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url !== '/api/agent/runs') {
      throw new Error(`Unexpected fetch: ${url}`);
    }
    runAttempts += 1;
    return runAttempts === 1 ? firstStart : Response.json({ runId: 'new-run' });
  });
  vi.stubGlobal('fetch', fetchMock);
  const onStart = vi.fn<(sessionId: string) => void>();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <MantineProvider>
        <NewChat onStart={onStart} />
      </MantineProvider>
    </QueryClientProvider>,
  );

  await screen.getByRole('button', { name: 'Model A' }).click();
  await screen.getByRole('menuitem', { name: 'Model B' }).click();
  const modelPicker = screen.getByRole('button', { name: 'Model B' });
  const composer = screen.getByPlaceholder(
    'Describe the app you want to build…',
  );
  await composer.fill('Build with the latest model');
  const send = screen.getByRole('button', { name: 'Send' });
  await send.click();

  await vi.waitFor(() => expect(runAttempts).toBe(1));
  await expect.element(modelPicker).toBeDisabled();
  rejectFirstStart?.();
  await vi.waitFor(() => expect(send.element()).toBeEnabled());
  await expect
    .element(composer)
    .toHaveTextContent('Build with the latest model');
  expect(fixtures.createSession).toHaveBeenCalledOnce();
  expect(fixtures.createSession).toHaveBeenCalledWith();

  await send.click();
  await vi.waitFor(() => expect(onStart).toHaveBeenCalledWith('new-session'));

  expect(fixtures.createSession).toHaveBeenCalledOnce();
  const bodies = fetchMock.mock.calls.map(([, init]) =>
    JSON.parse(String(init?.body)),
  );
  expect(bodies).toEqual([
    {
      sessionId: 'new-session',
      content: [{ type: 'text', text: 'Build with the latest model' }],
      images: [],
      attachmentIds: [],
      providerId: 'provider-b',
      modelId: 'model-b',
      thinkingLevel: 'off',
      clientMessageId: expect.any(String),
    },
    {
      sessionId: 'new-session',
      content: [{ type: 'text', text: 'Build with the latest model' }],
      images: [],
      attachmentIds: [],
      providerId: 'provider-b',
      modelId: 'model-b',
      thinkingLevel: 'off',
      clientMessageId: expect.any(String),
    },
  ]);
  // The failed start's response may have been lost: resend the same message.
  expect(bodies[1].clientMessageId).toBe(bodies[0].clientMessageId);
});

test('uploads a non-image file first and retains the draft when upload fails', async () => {
  let uploadAttempts = 0;
  const uploadedBodies: Uint8Array[] = [];
  const uploadedIds: string[] = [];
  let runBody: Record<string, unknown> | undefined;
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url.startsWith('/api/agent/sessions/new-session/attachments/')) {
      uploadAttempts += 1;
      uploadedIds.push(decodeURIComponent(url.split('/').at(-1) ?? ''));
      const file = init?.body as File;
      uploadedBodies.push(new Uint8Array(await file.arrayBuffer()));
      if (uploadAttempts === 1) {
        return new Response('Temporary upload failure', { status: 503 });
      }
      return Response.json({
        attachment: {
          id: uploadedIds.at(-1),
          name: 'payload.bin',
          mimeType: 'application/octet-stream',
          size: 5,
        },
      });
    }
    if (url === '/api/agent/runs') {
      runBody = JSON.parse(String(init?.body));
      return Response.json({ runId: 'new-run' });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  const onStart = vi.fn<(sessionId: string) => void>();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <MantineProvider>
        <NewChat onStart={onStart} />
      </MantineProvider>
    </QueryClientProvider>,
  );
  const composer = screen.getByPlaceholder(
    'Describe the app you want to build…',
  );
  await composer.fill('Inspect this binary file');
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('Missing attachment input');
  const transfer = new DataTransfer();
  transfer.items.add(
    new File([Uint8Array.from([0, 1, 255, 2, 3])], 'payload.bin', {
      type: 'application/octet-stream',
    }),
  );
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: transfer.files,
  });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await expect.element(screen.getByText('payload.bin')).toBeVisible();

  const send = screen.getByRole('button', { name: 'Send' });
  await send.click();
  await vi.waitFor(() => expect(uploadAttempts).toBe(1));
  await vi.waitFor(() => expect(send.element()).toBeEnabled());
  await expect.element(composer).toHaveTextContent('Inspect this binary file');
  await expect.element(screen.getByText('payload.bin')).toBeVisible();
  expect(onStart).not.toHaveBeenCalled();

  await send.click();
  await vi.waitFor(() => expect(onStart).toHaveBeenCalledWith('new-session'));

  expect(fixtures.createSession).toHaveBeenCalledOnce();
  expect(uploadedIds).toHaveLength(2);
  expect(uploadedIds[1]).toBe(uploadedIds[0]);
  expect(uploadedBodies).toEqual([
    Uint8Array.from([0, 1, 255, 2, 3]),
    Uint8Array.from([0, 1, 255, 2, 3]),
  ]);
  expect(runBody).toEqual({
    sessionId: 'new-session',
    content: [{ type: 'text', text: 'Inspect this binary file' }],
    images: [],
    attachmentIds: [uploadedIds[0]],
    providerId: 'provider-a',
    modelId: 'model-a',
    thinkingLevel: 'off',
    clientMessageId: expect.any(String),
  });
});
