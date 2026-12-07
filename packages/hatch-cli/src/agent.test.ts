import { createRouterTransport } from '@connectrpc/connect';
import { describe, expect, it } from 'vitest';
import { AgentService } from '../../hatch-platform-api/gen/hatch/platform/v1/agent_pb';
import { parseAgentCommand } from './agent';
import { cliClient } from './client';

const command = (...args: string[]) => parseAgentCommand(args, 0).command;
const rejected = (...args: string[]) => {
  try {
    parseAgentCommand(args, 0);
  } catch (error) {
    return (error as { message?: string }).message;
  }
  return 'accepted';
};

describe('agent session command arguments', () => {
  it('maps each command to one explicit operation', () => {
    expect(command('agent', 'session', 'list')).toEqual({
      kind: 'session-list',
      page: { limit: 0, cursor: undefined },
    });
    expect(
      command(
        'agent',
        'session',
        'list',
        '--app',
        'a1',
        '--limit',
        '20',
        '--cursor',
        'eyJ1IjoxfQ',
      ),
    ).toEqual({
      kind: 'session-list',
      appId: 'a1',
      page: { limit: 20, cursor: 'eyJ1IjoxfQ' },
    });
    expect(
      command('agent', 'session', 'rename', 'c1', '--title', '  Trip plan '),
    ).toEqual({ kind: 'session-rename', id: 'c1', title: 'Trip plan' });
    expect(command('agent', 'session', 'delete', 'c1', '--yes')).toEqual({
      kind: 'session-delete',
      id: 'c1',
    });
  });

  it('rejects unusable input before any request, naming the flag', () => {
    expect(rejected('agent', 'session', 'list', '--limit', '0')).toContain(
      '--limit',
    );
    expect(rejected('agent', 'session', 'list', '--limit', '101')).toContain(
      '--limit',
    );
    expect(
      rejected('agent', 'session', 'list', '--cursor', 'not a cursor'),
    ).toContain('--cursor');
    expect(rejected('agent', 'session', 'list', 'extra')).toContain(
      'positional',
    );
    expect(rejected('agent', 'session', 'rename', 'c1')).toContain('--title');
    expect(
      rejected('agent', 'session', 'rename', 'c1', '--title', '   '),
    ).toContain('--title');
    expect(
      rejected('agent', 'session', 'rename', 'c1', '--title', 'x'.repeat(201)),
    ).toContain('--title');
    expect(rejected('agent', 'session', 'rename', '--title', 'T')).toContain(
      'chat id',
    );
    expect(rejected('agent', 'session', 'delete', 'c1')).toContain('--yes');
    expect(rejected('agent', 'session', 'delete', '--yes')).toContain(
      'chat id',
    );
    expect(rejected('agent', 'session', 'archive', 'c1')).toContain(
      'list, rename or delete',
    );
    expect(rejected('agent', 'list')).toContain('agent session');
  });
});

describe('agent session client', () => {
  it('sends the page and prints documented fields and the next cursor', async () => {
    const requests: unknown[] = [];
    const client = cliClient(
      createRouterTransport(({ service }) => {
        service(AgentService, {
          listSessions: (request) => {
            requests.push({
              appId: request.appId,
              limit: request.limit,
              cursor: request.cursor,
            });
            return {
              sessions: [
                {
                  id: 'c1',
                  title: 'Trip plan',
                  appIds: ['a1'],
                  messageCount: 4,
                  updatedAt: '2026-12-01T10:00:00.000Z',
                  activity: 'needs_input',
                },
              ],
              nextCursor: request.cursor ? undefined : 'next',
            };
          },
          renameSession: () => ({}),
          deleteSession: () => ({}),
        });
      }),
    );
    expect(await client.agentSessions.list({ limit: 1 }, 'a1')).toEqual({
      sessions: [
        {
          id: 'c1',
          title: 'Trip plan',
          appIds: ['a1'],
          providerId: null,
          modelId: null,
          messageCount: 4,
          updatedAt: '2026-12-01T10:00:00.000Z',
          activity: 'needs_input',
        },
      ],
      nextCursor: 'next',
    });
    expect(
      await client.agentSessions.list({ limit: 1, cursor: 'next' }),
    ).not.toHaveProperty('nextCursor');
    expect(requests).toEqual([
      { appId: 'a1', limit: 1, cursor: undefined },
      { appId: undefined, limit: 1, cursor: 'next' },
    ]);
    expect(await client.agentSessions.rename('c1', 'New')).toEqual({
      id: 'c1',
      title: 'New',
    });
    expect(await client.agentSessions.delete('c1')).toEqual({
      id: 'c1',
      deleted: true,
    });
  });
});
