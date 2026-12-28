import { describe, expect, it } from 'vitest';
import {
  apnsKeyProblem,
  deliveryRequests,
  keyIdOf,
  kindsFrom,
  kindsProblem,
} from '../app/core/notification-settings';
import type { ApnsKey, KeyDraft } from '../app/core/notification-settings';

/** An instance that answers by method, and what it was asked. */
function instance(answers: Record<string, (body: never) => unknown> = {}) {
  const asked: [method: string, body: unknown][] = [];
  return {
    asked,
    requests: deliveryRequests({
      rpc: async (_service, method, body) => {
        asked.push([method, body]);
        return answers[method]?.(body as never) ?? {};
      },
    }),
  };
}

const PEM = '-----BEGIN PRIVATE KEY-----\nMIG\n-----END PRIVATE KEY-----';
const DEFAULT = {
  builtIn: true,
  topic: 'app.hatch.ios',
  teamId: 'HATCHTEAM1',
  production: true,
  sandbox: true,
  error: null,
  devices: 0,
  overridden: { production: false, sandbox: false },
};
const KEY: ApnsKey = {
  id: 'k1',
  topic: 'com.example.todo',
  teamId: 'TEAM000001',
  keyId: 'KEY0000001',
  production: true,
  sandbox: false,
  devices: 0,
  devicesWithout: 0,
};
const DRAFT: KeyDraft = {
  topic: 'com.example.todo',
  teamId: 'TEAM000001',
  keyId: 'KEY0000002',
  file: PEM,
  production: false,
  sandbox: true,
};

describe('notification settings', () => {
  it('reads an instance with nothing set up', async () => {
    // Connect leaves out what is empty, false or 0.
    const delivery = await instance().requests.read();
    expect(delivery).toMatchObject({
      destinations: [],
      groups: [],
      channels: [],
      routes: [],
      responseRoutes: [],
      sources: { apps: [], channels: [] },
      keys: [],
      defaultKey: { topic: null, production: false, devices: 0 },
    });
  });

  it('reads every page of the response routes', async () => {
    const { requests } = instance({
      ListResponseRoutes: ({ cursor }: { cursor?: string }) =>
        cursor
          ? {
              routes: [{ id: 'r2', sourceType: 'any', targetType: 'agent' }],
            }
          : {
              routes: [{ id: 'r1', sourceType: 'any', destinationId: 'd1' }],
              nextCursor: 'r1',
            },
    });
    expect((await requests.read()).responseRoutes).toMatchObject([
      { id: 'r1', target: { destinationId: 'd1' } },
      { id: 'r2', target: { chatId: null, instructions: null } },
    ]);
  });

  it('sends the whole list of members, an empty one too', async () => {
    const { requests, asked } = instance();
    await requests.groups.save('g1', {
      name: ' Phones ',
      description: null,
      members: [],
      addsDevices: false,
    });
    expect(asked).toEqual([
      [
        'UpdateGroup',
        {
          id: 'g1',
          name: 'Phones',
          description: '',
          destinationIds: { ids: [] },
          autoAddDevices: false,
        },
      ],
    ]);
  });

  it('leaves out what a route does not narrow', async () => {
    const { requests, asked } = instance();
    await requests.routes.add(
      { sourceType: 'any', sourceId: null, kind: null },
      { type: 'group', id: 'g1' },
      ' ',
    );
    await requests.responseRoutes.add(
      { sourceType: 'app', sourceId: 'a1', kind: 'due' },
      { instructions: '' },
      'Ask',
    );
    expect(asked.map(([, body]) => body)).toEqual([
      { sourceType: 'any', targetType: 'group', targetId: 'g1' },
      {
        sourceType: 'app',
        sourceId: 'a1',
        kind: 'due',
        name: 'Ask',
        agent: true,
      },
    ]);
  });

  it('takes an answer without the secret for no answer', async () => {
    const { requests } = instance();
    await expect(requests.destinations.newSecret('d1')).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('lists the kinds of the sources a route is about, each once', () => {
    const kind = (id: string) => ({ kind: id, name: id, description: null });
    const sources = {
      apps: [
        { id: 'a1', name: 'Garden', kinds: [kind('due'), kind('dry')] },
        { id: 'a2', name: 'Shed', kinds: [kind('due')] },
      ],
      channels: [{ id: 'c1', name: 'CI', kinds: [kind('failed')] }],
    };
    const of = (sourceType: 'any' | 'app' | 'channel', sourceId?: string) =>
      kindsFrom(sources, { sourceType, sourceId: sourceId ?? null }).map(
        (one) => one.kind,
      );
    expect(of('any')).toEqual(['due', 'dry', 'failed']);
    expect(of('app')).toEqual(['due', 'dry']);
    expect(of('app', 'a2')).toEqual(['due']);
    expect(of('channel')).toEqual(['failed']);
  });

  it('says what is wrong with the kinds of a channel', () => {
    const kind = (id: string, name = 'Name') => ({
      kind: id,
      name,
      description: '',
    });
    expect(kindsProblem([kind('a'), kind('b.c-d_1')])).toBeNull();
    expect(kindsProblem([kind('')])).toEqual({ row: 0, problem: 'id' });
    expect(kindsProblem([kind('a'), kind('-a')])).toEqual({
      row: 1,
      problem: 'id',
    });
    expect(kindsProblem([kind('a'), kind('a')])).toEqual({
      row: 1,
      problem: 'twice',
    });
    expect(kindsProblem([kind('a', ' ')])).toEqual({ row: 0, problem: 'name' });
  });

  it('says what is wrong with a push key', () => {
    const problem = (
      part: Partial<KeyDraft>,
      replacing: string | null = null,
      keys = [KEY],
    ) =>
      apnsKeyProblem(
        { ...DRAFT, ...part },
        { keys, defaultKey: DEFAULT },
        replacing,
      );
    expect(problem({})).toBeNull();
    expect(problem({ topic: 'com example' })).toMatchObject({ field: 'topic' });
    expect(problem({ file: null })).toEqual({
      field: 'file',
      problem: 'missing',
    });
    expect(problem({ file: 'a certificate' })).toEqual({
      field: 'file',
      problem: 'invalid',
    });
    expect(problem({ keyId: 'short' })).toMatchObject({ field: 'keyId' });
    expect(problem({ sandbox: false })).toMatchObject({
      field: 'environments',
    });
    // One key per app and environment, and one team per app.
    expect(problem({ production: true })).toEqual({
      field: 'topic',
      problem: 'taken',
    });
    expect(problem({ teamId: 'TEAM000002' })).toMatchObject({
      field: 'teamId',
      team: 'TEAM000001',
    });
    expect(problem({ topic: 'app.hatch.ios' })).toMatchObject({
      field: 'teamId',
      team: 'HATCHTEAM1',
    });
    // The one replaced is not in its own way.
    expect(
      problem({ production: true, teamId: 'TEAM000002' }, 'k1'),
    ).toBeNull();
  });

  it("reads the key's id from the name Apple gives the file", () => {
    expect(keyIdOf('AuthKey_ABCDE12345.p8')).toBe('ABCDE12345');
    expect(keyIdOf('AuthKey_ABCDE12345 (1).p8')).toBe('ABCDE12345');
    expect(keyIdOf('key.p8')).toBeNull();
  });
});
