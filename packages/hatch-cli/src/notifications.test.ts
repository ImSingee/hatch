import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRouterTransport } from '@connectrpc/connect';
import { describe, expect, it } from 'vitest';
import {
  NotificationService,
  type CreateApnsCredentialRequest,
  type CreateChannelRequest,
  type CreateResponseRouteRequest,
  type ListResponseRoutesRequest,
  type CreateRouteRequest,
  type DeleteNotificationRequest,
  type RecallNotificationRequest,
  type RespondToNotificationRequest,
  type ReplaceApnsCredentialRequest,
  type SendNotificationRequest,
  type UpdateGroupRequest,
  type UpdateNotificationRequest,
  type UpdateResponseRouteRequest,
  type UpdateRouteRequest,
} from '../../hatch-platform-api/gen/hatch/platform/v1/notification_pb';
import {
  CARD_EXAMPLES,
  MARKDOWN_EXAMPLE,
} from '../../hatch-platform-api/notification-content-examples';
import { CliError } from './error';
import {
  executeNotificationCall,
  parseNotificationCardCommand,
  parseNotificationCommand,
} from './notifications';

const argv = (...parts: string[]) => ['notification', ...parts];
const parse = (...parts: string[]) =>
  parseNotificationCommand(argv(...parts), 0).call;

function recordingTransport() {
  const received: {
    createRoute?: CreateRouteRequest;
    updateRoute?: UpdateRouteRequest;
    createChannel?: CreateChannelRequest;
    updateGroup?: UpdateGroupRequest;
    sendNotification?: SendNotificationRequest;
    updateNotification?: UpdateNotificationRequest;
    recallNotification?: RecallNotificationRequest;
    deleteNotification?: DeleteNotificationRequest;
    createApnsCredential?: CreateApnsCredentialRequest;
    replaceApnsCredential?: ReplaceApnsCredentialRequest;
  } = {};
  const transport = createRouterTransport(({ service }) => {
    service(NotificationService, {
      createRoute: (request) => {
        received.createRoute = request;
        return {
          route: {
            id: 'route-1',
            sourceType: request.sourceType,
            sourceId: request.sourceId,
            kind: request.kind,
            targetType: request.targetType,
            targetId: request.targetId,
            enabled: request.enabled ?? true,
            createdAt: 'now',
            updatedAt: 'now',
          },
        };
      },
      updateRoute: (request) => {
        received.updateRoute = request;
        return {};
      },
      createChannel: (request) => {
        received.createChannel = request;
        return {
          channel: {
            id: 'channel-1',
            name: request.name,
            kinds: request.kinds?.kinds ?? [],
            enabled: true,
            pushUrl:
              'https://hatch.example/api/notifications/channel/channel-1',
            createdAt: 'now',
            updatedAt: 'now',
          },
          token: 'hnc_secret-token',
        };
      },
      updateGroup: (request) => {
        received.updateGroup = request;
        return {
          group: {
            id: request.id,
            destinationIds: ['d1', ...request.addDestinationIds],
          },
        };
      },
      sendNotification: (request) => {
        received.sendNotification = request;
        return { notificationId: 'notification-1', deliveryCount: 0 };
      },
      updateNotification: (request) => {
        received.updateNotification = request;
        return { revision: 2, changed: true };
      },
      recallNotification: (request) => {
        received.recallNotification = request;
        return { revision: 3, changed: false };
      },
      deleteNotification: (request) => {
        received.deleteNotification = request;
        return {};
      },
      createApnsCredential: (request) => {
        received.createApnsCredential = request;
        return { credential: { id: 'credential-1', topic: request.topic } };
      },
      replaceApnsCredential: (request) => {
        received.replaceApnsCredential = request;
        return { credential: { id: request.id } };
      },
      deleteApnsCredential: () => ({ devicesWithoutKey: 2 }),
    });
  });
  return { transport, received };
}

describe('notification route commands', () => {
  it('maps create flags onto CreateRoute, including a disabled rule', async () => {
    const { transport, received } = recordingTransport();
    const result = await executeNotificationCall(
      transport,
      parse(
        'route',
        'create',
        '--source-type',
        'app',
        '--source',
        'app-1',
        '--kind',
        'order.shipped',
        '--group',
        'group-1',
        '--disabled',
      ),
    );
    expect(received.createRoute).toMatchObject({
      sourceType: 'app',
      sourceId: 'app-1',
      kind: 'order.shipped',
      targetType: 'group',
      targetId: 'group-1',
      enabled: false,
    });
    expect(result.text).toContain('app:app-1 / order.shipped');
  });

  it('requires exactly one target and no source for any-source rules', () => {
    expect(() =>
      parse(
        'route',
        'create',
        '--source-type',
        'any',
        '--group',
        'g',
        '--destination',
        'd',
      ),
    ).toThrow(/only one of --group, --destination/);
    expect(() => parse('route', 'create', '--source-type', 'any')).toThrow(
      /--group or --destination/,
    );
    expect(() =>
      parse(
        'route',
        'create',
        '--source-type',
        'any',
        '--source',
        'app-1',
        '--group',
        'g',
      ),
    ).toThrow(/--source cannot be combined/);
  });

  it('sends empty strings to clear source and kind filters on update', async () => {
    const { transport, received } = recordingTransport();
    await executeNotificationCall(
      transport,
      parse('route', 'update', 'route-1', '--any-source', '--any-kind'),
    );
    // Presence of an empty value means "match any"; absence means unchanged.
    expect(received.updateRoute?.sourceId).toBe('');
    expect(received.updateRoute?.kind).toBe('');
    expect(received.updateRoute?.targetId).toBeUndefined();
    expect(received.updateRoute?.enabled).toBeUndefined();
  });
});

describe('notification channel commands', () => {
  it('parses repeatable kinds and prints the one-time token and push URL', async () => {
    const { transport, received } = recordingTransport();
    const result = await executeNotificationCall(
      transport,
      parse(
        'channel',
        'create',
        '--name',
        'Monitoring',
        '--kind',
        'host.down:Host down',
        '--kind',
        'backup.done',
      ),
    );
    expect(received.createChannel?.kinds?.kinds).toEqual([
      expect.objectContaining({ kind: 'host.down', name: 'Host down' }),
      expect.objectContaining({ kind: 'backup.done', name: 'backup.done' }),
    ]);
    expect(result.text).toContain('Token: hnc_secret-token');
    expect(result.text).toContain(
      'https://hatch.example/api/notifications/channel/channel-1',
    );
    expect(result.json).toMatchObject({ token: 'hnc_secret-token' });
  });

  it('attaches kind descriptions to the declared kinds', () => {
    const call = parse(
      'channel',
      'update',
      'channel-1',
      '--kind',
      'host.down:Host down',
      '--kind',
      'backup.done',
      '--kind-description',
      'host.down=A monitored host stopped answering = alert',
    );
    expect(call.request.kinds).toEqual({
      kinds: [
        {
          kind: 'host.down',
          name: 'Host down',
          description: 'A monitored host stopped answering = alert',
        },
        { kind: 'backup.done', name: 'backup.done' },
      ],
    });
  });

  it('rejects descriptions that cannot apply to the replaced kind list', () => {
    // Without --kind the update would not touch kinds, so a description alone
    // must fail instead of being silently dropped.
    expect(() =>
      parse('channel', 'update', 'channel-1', '--kind-description', 'a=Text'),
    ).toThrow(/needs the full --kind list/);
    expect(() =>
      parse(
        'channel',
        'create',
        '--name',
        'X',
        '--kind',
        'a',
        '--kind-description',
        'b=Text',
      ),
    ).toThrow(/not in the --kind list/);
    expect(() =>
      parse(
        'channel',
        'create',
        '--name',
        'X',
        '--kind',
        'a',
        '--kind-description',
        'a',
      ),
    ).toThrow(/<kind>=<text>/);
  });

  it('rejects malformed kinds before calling the platform', () => {
    expect(() =>
      parse('channel', 'create', '--name', 'X', '--kind', 'Bad Kind'),
    ).toThrow(/Invalid kind/);
    expect(() => parse('channel', 'create', '--name', 'X')).toThrow(
      /at least one --kind/,
    );
  });
});

describe('notification send', () => {
  it('maps flags onto SendNotification and flags an unrouted result', async () => {
    const { transport, received } = recordingTransport();
    const result = await executeNotificationCall(
      transport,
      parse(
        'send',
        '--channel',
        'channel-1',
        '--kind',
        'build.failed',
        '--title',
        'master is red',
        '--body',
        'Build 42 failed',
        '--url',
        'https://ci.example/42',
        '--data',
        '{"build":42}',
        '--dedupe-key',
        'build-42',
      ),
    );
    expect(received.sendNotification).toMatchObject({
      channelId: 'channel-1',
      groupId: '',
      destinationId: '',
      kind: 'build.failed',
      title: 'master is red',
      body: 'Build 42 failed',
      url: 'https://ci.example/42',
      dataJson: '{"build":42}',
      dedupeKey: 'build-42',
    });
    // Unset lets the platform default to opening the URL on phone tap.
    expect(received.sendNotification?.autoOpenUrl).toBeUndefined();
    expect(result.json).toMatchObject({
      notificationId: 'notification-1',
      deduplicated: false,
      deliveryCount: 0,
    });
    expect(result.text).toMatch(/no route matched/);
  });

  it('sends straight to a group or destination without a kind', async () => {
    const { transport, received } = recordingTransport();
    const result = await executeNotificationCall(
      transport,
      parse('send', '--group', 'g1', '--title', 'Hi'),
    );
    expect(received.sendNotification).toMatchObject({
      channelId: '',
      groupId: 'g1',
      kind: '',
      title: 'Hi',
    });
    expect(result.text).toMatch(/group has no enabled destinations/);
    await executeNotificationCall(
      transport,
      parse('send', '--destination', 'd1', '--kind', 'ping', '--title', 'Hi'),
    );
    expect(received.sendNotification).toMatchObject({
      destinationId: 'd1',
      kind: 'ping',
    });
  });

  it('sends an explicit false to keep the notification page', async () => {
    const { transport, received } = recordingTransport();
    await executeNotificationCall(
      transport,
      parse(
        'send',
        '--destination',
        'd1',
        '--title',
        'Hi',
        '--url',
        'https://example.com',
        '--no-auto-open-url',
      ),
    );
    expect(received.sendNotification?.autoOpenUrl).toBe(false);
  });

  it('takes a priority by name or number and leaves it unset otherwise', () => {
    const priority = (...flags: string[]) =>
      parse('send', '--group', 'g1', '--title', 'Hi', ...flags).request
        .priority;
    expect(priority()).toBeUndefined();
    expect(priority('--priority', 'lowest')).toBe(-2);
    expect(priority('--priority', 'Low')).toBe(-1);
    expect(priority('--priority', 'normal')).toBe(0);
    expect(priority('--priority', 'high')).toBe(1);
    expect(priority('--priority=-2')).toBe(-2);
    expect(priority('--priority', '1')).toBe(1);
    for (const value of ['2', '-3', '0.5', 'urgent', 'emergency', ''])
      expect(() => priority(`--priority=${value}`)).toThrow(
        /Invalid --priority/,
      );
    // A bare negative reads as a flag; the error says how to write it.
    expect(() => priority('--priority', '-1')).toThrow(/--priority=-XYZ/);
  });

  it('rejects incomplete or malformed input before calling the platform', () => {
    expect(() => parse('send', '--title', 'Hi')).toThrow(
      /one of --channel, --group or --destination/,
    );
    expect(() =>
      parse('send', '--channel', 'c1', '--group', 'g1', '--title', 'Hi'),
    ).toThrow(/only one of --channel, --group, --destination/);
    // An empty id from an unset shell variable must not be ignored.
    for (const flag of ['--channel', '--group', '--destination'])
      expect(() =>
        parse('send', flag, '', '--kind', 'a', '--title', 'Hi'),
      ).toThrow(/non-empty id/);
    expect(() => parse('send', '--channel', 'c1', '--title', 'Hi')).toThrow(
      /--kind when sending to a channel/,
    );
    expect(() => parse('send', '--group', 'g1', '--kind', 'a')).toThrow(
      /--title/,
    );
    expect(() =>
      parse('send', '--group', 'g1', '--kind', 'Bad Kind', '--title', 'Hi'),
    ).toThrow(/Invalid kind/);
    expect(() =>
      parse('send', '--group', 'g1', '--title', 'Hi', '--data', '[]'),
    ).toThrow(/JSON object/);
    // The channel is a flag now, not a positional.
    expect(() =>
      parse('send', 'channel-1', '--kind', 'a', '--title', 'Hi'),
    ).toThrow(/no positional arguments/);
  });
});

describe('notification update and recall', () => {
  it('sends only the fields to change and empty values to clear', async () => {
    const { transport, received } = recordingTransport();
    const result = await executeNotificationCall(
      transport,
      parse(
        'update',
        'notification-1',
        '--title',
        'master is green',
        '--clear-body',
        '--no-auto-open-url',
        '--clear-data',
      ),
    );
    expect(received.updateNotification).toMatchObject({
      id: 'notification-1',
      title: 'master is green',
      body: '',
      autoOpenUrl: false,
      dataJson: '',
    });
    // Unset fields keep their value on the platform.
    expect(received.updateNotification?.url).toBeUndefined();
    expect(received.updateNotification?.silent).toBe(false);
    expect(result.text).toMatch(/revision 2/);
  });

  it('rejects edits that change nothing or contradict themselves', () => {
    expect(() => parse('update', 'notification-1', '--silent')).toThrow(
      /at least one change/,
    );
    expect(() =>
      parse('update', 'notification-1', '--body', 'x', '--clear-body'),
    ).toThrow(/only one of/);
    expect(() => parse('update', 'notification-1', '--data', '[]')).toThrow(
      /JSON object/,
    );
    expect(() => parse('update', '--title', 'x')).toThrow(/<notification-id>/);
    // The notification id alone identifies it; there is no channel to name.
    expect(() => parse('recall', 'channel-1', 'notification-1')).toThrow(
      /<notification-id>/,
    );
    expect(() =>
      parse('recall', 'notification-1', '--channel', 'channel-1'),
    ).toThrow(/Invalid notification arguments/);
  });

  it('maps silent edits and repeats alerts with no content fields', async () => {
    const { transport, received } = recordingTransport();
    await executeNotificationCall(
      transport,
      parse('update', 'notification-1', '--body', 'Corrected', '--silent'),
    );
    expect(received.updateNotification).toMatchObject({
      id: 'notification-1',
      body: 'Corrected',
      silent: true,
    });
    await executeNotificationCall(transport, parse('update', 'notification-1'));
    expect(received.updateNotification?.silent).toBe(false);
    expect(received.updateNotification?.body).toBeUndefined();
  });

  it('recalls by id and reports a repeated recall', async () => {
    const { transport, received } = recordingTransport();
    const result = await executeNotificationCall(
      transport,
      parse('recall', 'notification-1'),
    );
    expect(received.recallNotification).toMatchObject({
      id: 'notification-1',
    });
    expect(result.text).toMatch(/already recalled/);
  });

  it('deletes exactly one notification by id', async () => {
    const { transport, received } = recordingTransport();
    const result = await executeNotificationCall(
      transport,
      parse('delete', 'notification-1', '--yes'),
    );
    expect(received.deleteNotification).toMatchObject({
      id: 'notification-1',
    });
    expect(result.text).toContain('notification-1');
    // Permanent deletion needs explicit consent; nothing is sent without it.
    expect(() => parse('delete', 'notification-1')).toThrow(/--yes/);
    expect(() => parse('delete', '--yes')).toThrow(/<notification-id>/);
    expect(() =>
      parse('delete', 'notification-1', 'notification-2', '--yes'),
    ).toThrow(/<notification-id>/);
  });
});

describe('notification APNs credential commands', () => {
  const KEY =
    '-----BEGIN PRIVATE KEY-----\nc2VjcmV0\n-----END PRIVATE KEY-----\n';
  const file = async (contents: string | Uint8Array) => {
    const directory = await mkdtemp(join(tmpdir(), 'hatch-apns-'));
    const path = join(directory, 'AuthKey_TODOKEY001.p8');
    await writeFile(path, contents);
    return path;
  };
  const add = (path: string, ...rest: string[]) => [
    'apns-credential',
    'add',
    '--topic',
    'com.example.todo',
    '--team',
    'TEAMTODO01',
    '--key-id',
    'TODOKEY001',
    '--key-file',
    path,
    ...rest,
  ];

  it('sends the key file and environments without printing the key', async () => {
    const { transport, received } = recordingTransport();
    const path = await file(KEY);
    const result = await executeNotificationCall(
      transport,
      parse(...add(path, '--environment', 'both')),
    );
    expect(received.createApnsCredential).toMatchObject({
      topic: 'com.example.todo',
      teamId: 'TEAMTODO01',
      keyId: 'TODOKEY001',
      privateKey: KEY,
      production: true,
      sandbox: true,
    });
    expect(JSON.stringify(result)).not.toContain('c2VjcmV0');

    // Replacing leaves out what was not given, so it stays as it is.
    await executeNotificationCall(
      transport,
      parse(
        'apns-credential',
        'replace',
        'credential-1',
        '--key-id',
        'TODOKEY002',
        '--key-file',
        path,
      ),
    );
    const request = received.replaceApnsCredential!;
    expect(request).toMatchObject({ id: 'credential-1', keyId: 'TODOKEY002' });
    expect(request.teamId).toBeUndefined();
    expect(request.production).toBeUndefined();
    expect(request.sandbox).toBeUndefined();
  });

  it('says where a stored key comes before the default', () => {
    const { text } = parse('apns-credential', 'list');
    const defaultCredential = {
      source: 'builtin',
      topic: 'app.hatch.mobile',
      teamId: 'TEAMHATCH1',
      production: true,
      sandbox: true,
    };
    expect(text({ defaultCredential })).not.toContain('not used');
    expect(
      text({
        defaultCredential: { ...defaultCredential, overriddenSandbox: true },
      }),
    ).toContain('not used for sandbox: the stored key comes first');
  });

  it('pages the list', () => {
    expect(
      parse('apns-credential', 'list', '--limit', '1', '--cursor', '1').request,
    ).toMatchObject({ limit: 1, cursor: '1' });
  });

  it('rejects unusable input before any request', async () => {
    const { transport, received } = recordingTransport();
    const path = await file(KEY);
    expect(() => parse(...add(path))).toThrow(/--environment/);
    expect(() => parse(...add(path, '--environment', 'dev'))).toThrow(
      /--environment/,
    );
    expect(() =>
      parse(...add(path, '--environment', 'both', '--team', 'x')),
    ).toThrow(/--team/);
    expect(() =>
      parse(
        ...add(path, '--environment', 'both', '--topic'),
        'com.example.todo.push-type.liveactivity',
      ),
    ).toThrow(/--topic/);
    await expect(
      executeNotificationCall(
        transport,
        parse(...add(await file('secret text'), '--environment', 'both')),
      ),
    ).rejects.toThrow(/^--key-file is not a \.p8 key file/);
    // A file that cannot be used is blamed on the flag that names it.
    for (const [bad, code] of [
      [join(tmpdir(), 'hatch-apns-missing.p8'), 'input_unreadable'],
      [await file(KEY.repeat(100)), 'input_too_large'],
      [await file(new Uint8Array([0xff, 0xfe])), 'invalid_input'],
    ] as const) {
      await expect(
        executeNotificationCall(
          transport,
          parse(...add(bad, '--environment', 'both')),
        ),
      ).rejects.toMatchObject({
        code,
        message: expect.stringContaining('--key-file'),
      });
    }
    expect(received.createApnsCredential).toBeUndefined();
  });

  it('deletes only with --yes and says what that leaves without a key', async () => {
    const { transport } = recordingTransport();
    expect(() => parse('apns-credential', 'delete', 'credential-1')).toThrow(
      /--yes/,
    );
    const result = await executeNotificationCall(
      transport,
      parse('apns-credential', 'delete', 'credential-1', '--yes'),
    );
    expect(result.text).toContain('2 devices have no key now');
  });
});

describe('notification group commands', () => {
  it('distinguishes clearing members from leaving them unchanged', async () => {
    const { transport, received } = recordingTransport();
    await executeNotificationCall(
      transport,
      parse('group', 'update', 'group-1', '--clear-destinations'),
    );
    expect(received.updateGroup?.destinationIds?.ids).toEqual([]);

    await executeNotificationCall(
      transport,
      parse('group', 'update', 'group-1', '--name', 'Phones'),
    );
    expect(received.updateGroup?.destinationIds).toBeUndefined();
    expect(() =>
      parse(
        'group',
        'update',
        'group-1',
        '--destination',
        'd',
        '--clear-destinations',
      ),
    ).toThrow(/only one of/);
  });

  it('adds and removes single destinations beside the full list', async () => {
    const { transport, received } = recordingTransport();
    const update = (...flags: string[]) =>
      parse('group', 'update', 'group-1', ...flags);
    await executeNotificationCall(
      transport,
      update(
        '--add-destination',
        'd2',
        '--add-destination',
        'd3',
        '--remove-destination',
        'd4',
      ),
    );
    expect(received.updateGroup).toMatchObject({
      addDestinationIds: ['d2', 'd3'],
      removeDestinationIds: ['d4'],
    });
    expect(received.updateGroup?.destinationIds).toBeUndefined();

    // The answer still has it: a platform that ignored the request.
    await expect(
      executeNotificationCall(transport, update('--remove-destination', 'd1')),
    ).rejects.toMatchObject({ code: 'platform_unsupported', exitCode: 6 });

    expect(() =>
      update('--add-destination', 'd2', '--clear-destinations'),
    ).toThrow(/not both/);
    expect(() =>
      update('--add-destination', 'd2', '--remove-destination', 'd2'),
    ).toThrow(/both name "d2"/);
    expect(() => update('--remove-destination', '')).toThrow(/needs an id/);
    expect(() => update('--add-destination', 'd'.repeat(65))).toThrow(
      /--add-destination takes ids of at most 64/,
    );
    expect(() =>
      update(
        ...Array.from({ length: 201 }, (_, i) => `--add-destination=${i}`),
      ),
    ).toThrow(/--add-destination at most 200/);
  });

  it('sends an explicit false to stop auto-adding devices', async () => {
    const { transport, received } = recordingTransport();
    await executeNotificationCall(
      transport,
      parse('group', 'update', 'group-1', '--no-auto-add-devices'),
    );
    expect(received.updateGroup?.autoAddDevices).toBe(false);

    await executeNotificationCall(
      transport,
      parse('group', 'update', 'group-1', '--name', 'Phones'),
    );
    expect(received.updateGroup?.autoAddDevices).toBeUndefined();
  });
});

describe('notification reply commands', () => {
  function replyTransport() {
    const received: {
      sendNotification?: SendNotificationRequest;
      respondToNotification?: RespondToNotificationRequest;
      createResponseRoute?: CreateResponseRouteRequest;
      updateResponseRoute?: UpdateResponseRouteRequest;
      listResponseRoutes?: ListResponseRoutesRequest;
    } = {};
    const transport = createRouterTransport(({ service }) => {
      service(NotificationService, {
        sendNotification: (request) => {
          received.sendNotification = request;
          return { notificationId: 'notification-1', deliveryCount: 1 };
        },
        respondToNotification: (request) => {
          received.respondToNotification = request;
          return {
            response: {
              answers: request.answers,
              respondedByName: 'Ada',
              via: request.via ?? 'cli',
              respondedAt: 'now',
            },
          };
        },
        listResponseRoutes: (request) => {
          received.listResponseRoutes = request;
          return { routes: [] };
        },
        createResponseRoute: (request) => {
          received.createResponseRoute = request;
          return {
            route: {
              id: 'response-route-1',
              sourceType: request.sourceType,
              sourceId: request.sourceId,
              kind: request.kind,
              destinationId: request.destinationId,
              enabled: request.enabled ?? true,
              createdAt: 'now',
              updatedAt: 'now',
            },
          };
        },
        updateResponseRoute: (request) => {
          received.updateResponseRoute = request;
          return {};
        },
      });
    });
    return { transport, received };
  }

  it('validates --reply locally and sends the normalized form', async () => {
    const { transport, received } = replyTransport();
    await executeNotificationCall(
      transport,
      parse(
        'send',
        '--channel',
        'channel-1',
        '--kind',
        'deploy',
        '--title',
        'Deploy?',
        '--reply',
        JSON.stringify({
          fields: [
            {
              id: 'decision',
              type: 'buttons',
              label: 'Approve?',
              options: [{ id: 'yes', label: 'Yes' }],
            },
          ],
        }),
      ),
    );
    expect(received.sendNotification?.reply).toMatchObject({
      submitLabel: 'Submit',
      fields: [
        {
          id: 'decision',
          type: 'buttons',
          required: true,
          options: [{ id: 'yes', label: 'Yes', destructive: false }],
        },
      ],
    });

    const bad = parse(
      'send',
      '--channel',
      'channel-1',
      '--kind',
      'deploy',
      '--title',
      'Deploy?',
      '--reply',
      '{"fields":[{"id":"Bad","type":"text","label":"x"}]}',
    );
    await expect(executeNotificationCall(transport, bad)).rejects.toThrow(
      /^--reply: fields\.0\.id: field id must start/,
    );
    expect(() =>
      parse(
        'send',
        '--channel',
        'channel-1',
        '--kind',
        'deploy',
        '--title',
        'x',
        '--reply',
        '{}',
        '--reply-file',
        'form.json',
      ),
    ).toThrow(/only one of --reply, --reply-file/);
    expect(() =>
      parse(
        'send',
        '--channel',
        'channel-1',
        '--kind',
        'deploy',
        '--title',
        'x',
        '--reply',
        '{',
      ),
    ).toThrow('--reply must be valid JSON.');
  });

  it('maps --answer pairs, repeating a field into a list', async () => {
    const { transport, received } = replyTransport();
    const result = await executeNotificationCall(
      transport,
      parse(
        'respond',
        'notification-1',
        '--answer',
        'when=am',
        '--answer',
        'who=ada',
        '--answer',
        'who=bob',
        '--answer',
        'note=a=b',
        '--round',
        '3',
      ),
    );
    const answers = received.respondToNotification?.answers ?? {};
    expect(received.respondToNotification?.via).toBe('cli');
    expect(received.respondToNotification?.round).toBe(3);
    expect(answers.when?.answer).toEqual({ case: 'value', value: 'am' });
    expect(answers.note?.answer).toEqual({ case: 'value', value: 'a=b' });
    expect(answers.who?.answer).toMatchObject({
      case: 'optionIds',
      value: { ids: ['ada', 'bob'] },
    });
    expect(result.text).toContain('Answered notification notification-1');
  });

  it('rejects missing, mixed and malformed answers before any request', async () => {
    expect(() => parse('respond', 'n')).toThrow(/Supply --answer/);
    expect(() =>
      parse('respond', 'n', '--answer', 'a=b', '--answers', '{}'),
    ).toThrow(/either --answer or --answers/);
    expect(() => parse('respond', 'n', '--answer', 'a=b')).toThrow(
      /Supply --round <n>/,
    );
    expect(() =>
      parse('respond', 'n', '--round', '1', '--answer', 'novalue'),
    ).toThrow(/must be <field-id>=<value>/);
    for (const round of ['0', '1.5', 'two']) {
      expect(() =>
        parse('respond', 'n', '--answer', 'a=b', '--round', round),
      ).toThrow(/--round must be a positive integer/);
    }
    const { transport, received } = replyTransport();
    await expect(
      executeNotificationCall(
        transport,
        parse('respond', 'n', '--round', '1', '--answers', '{"a":1}'),
      ),
    ).rejects.toThrow(/answer "a" must be a string or a list/);
    expect(received.respondToNotification).toBeUndefined();
  });

  it('maps response-route flags, clearing filters with --any-*', async () => {
    const { transport, received } = replyTransport();
    await executeNotificationCall(
      transport,
      parse(
        'response-route',
        'create',
        '--source-type',
        'channel',
        '--source',
        'channel-1',
        '--kind',
        'deploy',
        '--destination',
        'webhook-1',
      ),
    );
    expect(received.createResponseRoute).toMatchObject({
      sourceType: 'channel',
      sourceId: 'channel-1',
      kind: 'deploy',
      destinationId: 'webhook-1',
    });
    await executeNotificationCall(
      transport,
      parse('response-route', 'update', 'route-1', '--any-kind', '--disable'),
    );
    expect(received.updateResponseRoute).toMatchObject({
      id: 'route-1',
      kind: '',
      enabled: false,
    });
    expect(() =>
      parse('response-route', 'create', '--source-type', 'any'),
    ).toThrow('Supply --destination <id> or --agent.');
    expect(() => parse('response-route', 'update', 'route-1')).toThrow(
      'Supply at least one response route change.',
    );
  });

  it('pages response-route list and rejects an unusable --limit', async () => {
    const { transport, received } = replyTransport();
    await executeNotificationCall(
      transport,
      parse('response-route', 'list', '--limit', '20', '--cursor', 'route-9'),
    );
    expect(received.listResponseRoutes).toMatchObject({
      limit: 20,
      cursor: 'route-9',
    });
    expect(() => parse('response-route', 'list', '--limit', '0')).toThrow(
      '--limit must be an integer between 1 and 100.',
    );
  });

  it('lists in timeline order with --order activity and rejects other orders', () => {
    expect(
      parse('list', '--order', 'activity', '--cursor', '1764000000000.X')
        .request,
    ).toMatchObject({ order: 'activity', cursor: '1764000000000.X' });
    expect(parse('list').request).toMatchObject({ order: undefined });
    expect(() => parse('list', '--order', 'updated')).toThrow(
      '--order must be created or activity.',
    );
  });
});

describe('earlier versions', () => {
  it('pages with --limit and --cursor and rejects an unusable limit', () => {
    expect(
      parse('revisions', 'n-1', '--limit', '5', '--cursor', '12').request,
    ).toMatchObject({ id: 'n-1', limit: 5, cursor: '12' });
    expect(parse('revisions', 'n-1').request).toMatchObject({
      id: 'n-1',
      limit: 0,
    });
    expect(() => parse('revisions', 'n-1', '--limit', '500')).toThrow(
      '--limit must be an integer between 1 and 100.',
    );
  });
});

describe('read position commands', () => {
  it('marks through one notification or all of them, and needs exactly one', () => {
    expect(parse('mark-read', '--through', 'n-1').request).toMatchObject({
      through: { case: 'notificationId', value: 'n-1' },
    });
    expect(parse('mark-read', '--latest').request).toMatchObject({
      through: { case: 'latest', value: true },
    });
    expect(() => parse('mark-read')).toThrow(
      'Supply --through <notification-id> or --latest.',
    );
    expect(() => parse('mark-read', '--through', 'n-1', '--latest')).toThrow(
      'Use either --through <notification-id> or --latest, not both.',
    );
    expect(
      parse('mark-read', '--through', 'n-1', '--at', '2026-11-25T01:02:03.456Z')
        .request,
    ).toMatchObject({
      through: { case: 'notificationId', value: 'n-1' },
      activityAt: '2026-11-25T01:02:03.456Z',
    });
    expect(() => parse('mark-read', '--latest', '--at', '2026-11-25')).toThrow(
      '--at needs --through <notification-id>.',
    );
    expect(() =>
      parse('mark-read', '--through', 'n-1', '--at', 'yesterday'),
    ).toThrow(/--at must be an ISO 8601 time/);
    expect(parse('unread').method).toBe('getNotificationReadState');
  });

  it('counts unread ones from a read position given, whole or refused', () => {
    expect(parse('unread').request).toEqual({});
    expect(
      parse('unread', '--after-id', 'n-1', '--after-at', '2026-11-25T01:02:03Z')
        .request,
    ).toEqual({
      from: {
        case: 'after',
        value: {
          notificationId: 'n-1',
          activityAt: '2026-11-25T01:02:03.000Z',
        },
      },
    });
    expect(
      parse('unread', '--after-time', '2026-11-25T01:00:00.000Z').request,
    ).toEqual({
      from: { case: 'afterTime', value: '2026-11-25T01:00:00.000Z' },
    });
    expect(() => parse('unread', '--after-id', 'n-1')).toThrow(
      '--after-id needs --after-at <activity-time>.',
    );
    expect(() => parse('unread', '--after-at', '2026-11-25T01:02:03Z')).toThrow(
      /^--after-at needs --after-id <notification-id>/,
    );
    expect(() =>
      parse(
        'unread',
        '--after-time',
        '2026-11-25T01:00:00Z',
        '--after-id',
        'n-1',
        '--after-at',
        '2026-11-25T01:02:03Z',
      ),
    ).toThrow(
      'Use either --after-id with --after-at, or --after-time, not both.',
    );
    expect(() =>
      parse('unread', '--after-id', 'n-1', '--after-at', 'yesterday'),
    ).toThrow(/^--after-at must be an RFC 3339 time with an offset/);
    // Not rolled into the next month, read in the local time zone, nor
    // moved past year 9999 by its offset.
    for (const time of [
      'soon',
      '2026-02-30T00:00:00Z',
      '2026-11-25T01:00:00',
      '2026-11-25',
      '9999-12-31T23:59:59-01:00',
    ])
      expect(() => parse('unread', '--after-time', time)).toThrow(
        /^--after-time must be an RFC 3339 time with an offset/,
      );
    expect(
      parse('unread', '--after-time', '2024-02-29T09:00:00+08:00').request,
    ).toEqual({
      from: { case: 'afterTime', value: '2024-02-29T01:00:00.000Z' },
    });
    expect(
      parse('unread', '--after-time', '2024-02-29t01:00:00.1234567890z')
        .request,
    ).toEqual({
      from: { case: 'afterTime', value: '2024-02-29T01:00:00.123Z' },
    });
    expect(() =>
      parse('unread', '--after-id', '', '--after-at', '2026-11-25T01:02:03Z'),
    ).toThrow('--after-id must be a notification id of 1 to 64 characters.');
  });
});

describe('asking a new question in an edit', () => {
  const form =
    '{"fields":[{"id":"merge","type":"buttons","label":"Merge?","options":[{"id":"merge","label":"Merge"},{"id":"hold","label":"Hold"}]}]}';

  it('sends the whole new form, or clears it, and rejects both at once', async () => {
    const { transport, received } = recordingTransport();
    await executeNotificationCall(
      transport,
      parse('update', 'notification-1', '--reply', form, '--silent'),
    );
    expect(received.updateNotification?.reply?.fields[0]).toMatchObject({
      id: 'merge',
    });
    expect(received.updateNotification?.clearReply).toBe(false);

    await executeNotificationCall(
      transport,
      parse('update', 'notification-1', '--clear-reply'),
    );
    expect(received.updateNotification).toMatchObject({ clearReply: true });
    expect(received.updateNotification?.reply).toBeUndefined();

    expect(() =>
      parse('update', 'notification-1', '--reply', form, '--clear-reply'),
    ).toThrow('Use either --reply/--reply-file or --clear-reply, not both.');
    await expect(
      executeNotificationCall(
        transport,
        parse('update', 'notification-1', '--reply', '{"fields":[]}'),
      ),
    ).rejects.toThrow(/--reply/);
  });
});

describe('cards', () => {
  it('rejects the #319 {status, block} card and --clear-card before any request', () => {
    expect(() =>
      parse(
        'update',
        'notification-1',
        '--card',
        '{"status":{"label":"CI failed","tone":"danger"}}',
      ),
    ).toThrow(/^--card:/);
    expect(() => parse('update', 'notification-1', '--clear-card')).toThrow(
      /clear-card/,
    );
  });
});

describe('response routes to the Agent', () => {
  it('maps the agent target and rejects contradictory or orphaned options', () => {
    expect(
      parse(
        'response-route',
        'create',
        '--source-type',
        'channel',
        '--agent',
        '--agent-instructions',
        'Fix the failing check.',
      ).request,
    ).toMatchObject({
      agent: true,
      destinationId: undefined,
      agentInstructions: 'Fix the failing check.',
    });
    expect(() =>
      parse('response-route', 'create', '--source-type', 'any'),
    ).toThrow('Supply --destination <id> or --agent.');
    expect(() =>
      parse(
        'response-route',
        'create',
        '--source-type',
        'any',
        '--destination',
        'd-1',
        '--agent',
      ),
    ).toThrow('Use either --destination <id> or --agent, not both.');
    expect(() =>
      parse(
        'response-route',
        'create',
        '--source-type',
        'any',
        '--destination',
        'd-1',
        '--agent-session',
        's-1',
      ),
    ).toThrow('--agent-session and --agent-instructions need --agent.');

    expect(
      parse(
        'response-route',
        'update',
        'route-1',
        '--chat-per-notification',
        '--clear-agent-instructions',
      ).request,
    ).toMatchObject({ agentSessionId: '', agentInstructions: '' });
    expect(() =>
      parse(
        'response-route',
        'update',
        'route-1',
        '--destination',
        'd-1',
        '--agent-instructions',
        'x',
      ),
    ).toThrow(/Agent options cannot be combined with --destination/);
  });
});

/** The `CliError` a call throws, so tests can check its code and details. */
function thrown(run: () => unknown): CliError {
  try {
    run();
  } catch (error) {
    if (error instanceof CliError) return error;
    throw error;
  }
  throw new Error('expected a CliError');
}

const example = (id: string) => {
  const found = CARD_EXAMPLES.find((entry) => entry.id === id);
  if (!found?.markup) throw new Error(`no card example ${id}`);
  return found;
};

describe('notification content: text, Markdown or a card', () => {
  const to = ['send', '--group', 'g1'] as const;

  it('maps each content flag onto its own SendNotification field', async () => {
    const { transport, received } = recordingTransport();
    await executeNotificationCall(
      transport,
      parse(
        ...to,
        '--title',
        'Backup done',
        '--body',
        '14 GB',
        '--summary',
        ' Nightly backup ',
      ),
    );
    expect(received.sendNotification).toMatchObject({
      title: 'Backup done',
      body: '14 GB',
      summary: 'Nightly backup',
    });

    await executeNotificationCall(
      transport,
      parse(
        ...to,
        '--markdown',
        MARKDOWN_EXAMPLE.markdown!,
        '--summary',
        MARKDOWN_EXAMPLE.summary,
      ),
    );
    expect(received.sendNotification).toMatchObject({
      title: '',
      markdown: MARKDOWN_EXAMPLE.markdown,
      summary: MARKDOWN_EXAMPLE.summary,
    });
    expect(received.sendNotification?.cardMarkup).toBeUndefined();

    const card = example('pr261-failed');
    await executeNotificationCall(
      transport,
      parse(...to, '--card', card.markup!, '--summary', card.summary),
    );
    expect(received.sendNotification).toMatchObject({
      cardMarkup: card.markup,
      summary: card.summary,
    });
    expect(received.sendNotification?.cardJson).toBeUndefined();

    // A first character "{" makes it a JSON tree.
    const tree = JSON.stringify({
      type: 'Card',
      props: { status: 'Done', tone: 'success' },
      children: [{ type: 'Title', children: ['Deployed'] }],
    });
    await executeNotificationCall(
      transport,
      parse(...to, '--card', `  ${tree}`, '--summary', 'Deployed'),
    );
    expect(received.sendNotification).toMatchObject({ cardJson: tree });
    expect(received.sendNotification?.cardMarkup).toBeUndefined();
  });

  it('reads Markdown and cards from files, checking them before any request', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hatch-cli-content-'));
    const markup = join(dir, 'card.xml');
    const bad = join(dir, 'bad.xml');
    const notes = join(dir, 'notes.md');
    await writeFile(markup, example('deploy').markup!);
    await writeFile(
      bad,
      '<Card>\n  <Title>x</Title>\n  <Fields><Bogus /></Fields>\n</Card>',
    );
    await writeFile(notes, MARKDOWN_EXAMPLE.markdown!);
    const { transport, received } = recordingTransport();
    await executeNotificationCall(
      transport,
      parse(...to, '--card-file', markup, '--summary', 'v12 deployed'),
    );
    expect(received.sendNotification?.cardMarkup).toBe(
      example('deploy').markup,
    );
    await executeNotificationCall(
      transport,
      parse('update', 'notification-1', '--markdown-file', notes, '--silent'),
    );
    expect(received.updateNotification).toMatchObject({
      markdown: MARKDOWN_EXAMPLE.markdown,
      silent: true,
    });

    delete received.sendNotification;
    const failure = await executeNotificationCall(
      transport,
      parse(...to, '--card-file', bad, '--summary', 'x'),
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      code: 'invalid_content',
      exitCode: 2,
      details: { flag: '--card-file', issues: [{ line: 3, column: 11 }] },
    });
    expect((failure as Error).message).toMatch(
      /^--card-file: 3:11: <Bogus> is not a component; allowed inside <Fields>: Field/,
    );
    expect(() =>
      parse(...to, '--card-file', markup, '--title', 'Deployed'),
    ).toThrow(/--card-file cannot be combined with --title/);
    expect(received.sendNotification).toBeUndefined();
  });

  it('rejects contradictory or incomplete content before any request', () => {
    const card = example('deploy');
    expect(() =>
      parse(
        ...to,
        '--markdown',
        '# Hi',
        '--card',
        card.markup!,
        '--summary',
        's',
      ),
    ).toThrow(/only one kind of content/);
    expect(() => parse(...to, '--markdown', '# Hi')).toThrow(
      /--markdown needs --summary/,
    );
    expect(() => parse(...to, '--card', card.markup!)).toThrow(
      /--card needs --summary/,
    );
    expect(() => parse(...to, '--card-file', 'card.xml')).toThrow(
      /--card-file needs --summary/,
    );
    expect(() =>
      parse(...to, '--markdown', '# Hi', '--title', 'Hi', '--summary', 's'),
    ).toThrow('--markdown cannot be combined with --title');
    expect(() =>
      parse(...to, '--card', card.markup!, '--body', 'x', '--summary', 's'),
    ).toThrow('--card cannot be combined with --body');
    expect(() => parse(...to, '--body', 'x')).toThrow('--body needs --title.');
    expect(() =>
      parse(...to, '--title', 'x', '--summary', 'two\nlines'),
    ).toThrow('--summary must be one line, without line breaks.');
    expect(() =>
      parse(...to, '--title', 'x', '--summary', 'y'.repeat(201)),
    ).toThrow('--summary must be at most 200 characters.');
    expect(() => parse(...to, '--title', 'x', '--summary', ' ')).toThrow(
      '--summary cannot be empty.',
    );
    for (const card of [
      '{"type":"Card","children":[{"type":"Title","children":["x"]}]}',
      example('deploy').markup!,
    ])
      expect(() => parse(...to, '--title', ' ', '--card', card)).toThrow(
        '--title cannot be empty.',
      );
    // Inline inputs make the card's own reply form.
    expect(() =>
      parse(
        ...to,
        '--card',
        example('pr261-failed').markup!,
        '--summary',
        's',
        '--reply',
        '{"fields":[{"id":"ok","type":"buttons","label":"OK?","options":[{"id":"yes","label":"Yes"}]}]}',
      ),
    ).toThrow(/has inline inputs .* drop --reply/);
    expect(() =>
      parse(...to, '--card-file', '-', '--reply-file', '-', '--summary', 's'),
    ).toThrow(/Only one input can be read from stdin/);

    const error = thrown(() =>
      parse(
        ...to,
        '--card',
        '<Card tone="red">\n  <Titel>x</Titel>\n</Card>',
        '--summary',
        's',
      ),
    );
    expect(error.code).toBe('invalid_content');
    expect(error.message.split('\n')).toEqual([
      '--card:',
      '  1:7: <Card> tone must be one of neutral, info, success, warning, danger, working',
      expect.stringMatching(
        /^ {2}2:3: <Titel> is not a component; allowed inside <Card>: .*Title/,
      ),
      'Components and props: hatch notification card catalog.',
    ]);
  });

  it('maps summary changes on update and keeps content flags apart', async () => {
    const { transport, received } = recordingTransport();
    await executeNotificationCall(
      transport,
      parse('update', 'notification-1', '--clear-summary', '--silent'),
    );
    expect(received.updateNotification).toMatchObject({ clearSummary: true });
    expect(received.updateNotification?.summary).toBeUndefined();

    // The platform keeps the current summary when none is given.
    await executeNotificationCall(
      transport,
      parse('update', 'notification-1', '--card', example('deploy').markup!),
    );
    expect(received.updateNotification).toMatchObject({
      cardMarkup: example('deploy').markup,
      clearSummary: false,
    });
    expect(received.updateNotification?.summary).toBeUndefined();

    expect(() =>
      parse('update', 'notification-1', '--summary', 'x', '--clear-summary'),
    ).toThrow('Use either --summary or --clear-summary, not both.');
    expect(() =>
      parse(
        'update',
        'notification-1',
        '--markdown',
        '# Hi',
        '--clear-summary',
      ),
    ).toThrow('--markdown cannot be combined with --clear-summary');
    expect(() =>
      parse(
        'update',
        'notification-1',
        '--card',
        example('deploy').markup!,
        '--clear-body',
      ),
    ).toThrow('--card cannot be combined with --clear-body');
    expect(() => parse('update', 'notification-1', '--summary', '')).toThrow(
      '--summary cannot be empty; use --clear-summary to remove it.',
    );
  });
});

describe('notification card check and catalog (offline)', () => {
  const run = (...parts: string[]) =>
    parseNotificationCardCommand(argv('card', ...parts), 0).run(
      new AbortController().signal,
    );

  it('prints the plain text, the inline reply form and canonical markup', async () => {
    const card = example('pr261-failed');
    const result = await run('check', card.markup!);
    expect(result.text).toContain('Valid card.');
    expect(result.text).toContain(
      'Plain text:\nCI 失败\nframe PATCH bodies when proxying to app backends\n',
    );
    expect(result.text).toContain(
      'Reply form from its inline inputs (submit: Submit):\n  next (buttons) — fix=修复它, skip=先不管',
    );
    expect(result.json).toMatchObject({
      ok: true,
      reply: { fields: [{ id: 'next', type: 'buttons', required: true }] },
      content: { type: 'Card', props: { icon: 'pr', status: 'CI 失败' } },
    });
    // The canonical markup checks again to the same card.
    const again = await run(
      'check',
      (result.json as { markup: string }).markup,
    );
    expect(again.json).toEqual(result.json);
  });

  it('reports line:column problems as invalid_content', async () => {
    const failure = await run(
      'check',
      '<Card>\n  <Title>x</Title\n</Card>',
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      code: 'invalid_content',
      exitCode: 2,
      details: { issues: [{ line: 3, column: 1 }] },
    });
    expect((failure as Error).message).toMatch(/^3:1: /);
    await expect(
      run('check', '{"type":"Card","children":[{"type":"Nope"}]}'),
    ).rejects.toThrow(/^children\.0: <Nope> is not a component/);
  });

  it('takes the card from exactly one of an argument or --file', () => {
    expect(() =>
      parseNotificationCardCommand(argv('card', 'check'), 0),
    ).toThrow('Supply the card: <markup> or --file <path|->.');
    expect(() =>
      parseNotificationCardCommand(
        argv('card', 'check', '<Card />', '--file', 'a.xml'),
        0,
      ),
    ).toThrow('Use either <markup> or --file <path|->, not both.');
    expect(() =>
      parseNotificationCardCommand(argv('card', 'catalog', 'extra'), 0),
    ).toThrow('This command takes no positional arguments.');
  });

  it('lists every card component with its props', async () => {
    const result = await run('catalog');
    const catalog = result.json as {
      components: { name: string; props: { name: string }[] }[];
    };
    expect(catalog.components.map((entry) => entry.name)).toContain('Steps');
    expect(catalog.components.map((entry) => entry.name)).not.toContain(
      'Document',
    );
    expect(
      catalog.components
        .find((entry) => entry.name === 'Step')
        ?.props.map((prop) => prop.name),
    ).toEqual(expect.arrayContaining(['state', 'detail']));
    expect(result.text).toMatch(/<Step> .*\n {4}goes: only inside <Steps>/);
  });
});

describe('notification get shows the content by format', () => {
  function getTransport(summary: Record<string, unknown>) {
    return createRouterTransport(({ service }) => {
      service(NotificationService, {
        getNotification: () => ({
          notification: {
            summary: {
              id: 'n-1',
              sourceType: 'channel',
              sourceName: 'CI',
              kind: 'build',
              kindName: 'Build',
              status: 'delivered',
              revision: 1,
              ...summary,
            },
          },
        }),
      });
    });
  }
  const get = async (summary: Record<string, unknown>) =>
    (await executeNotificationCall(getTransport(summary), parse('get', 'n-1')))
      .text;

  it('prints title and body, with the summary when a text one has it', async () => {
    const text = await get({
      format: 'text',
      title: 'Backup done',
      body: '14 GB in 3 minutes',
      summary: 'Nightly backup',
    });
    expect(text).toMatch(
      /^Backup done \(delivered\)\n[^]*Format: text\nSummary: Nightly backup\n\n14 GB in 3 minutes\n/,
    );
    // An older server sends no format: it is text.
    expect(await get({ title: 'Old', body: 'Body' })).toMatch(
      /Format: text\n\nBody\n/,
    );
  });

  it('prints the summary and source of a Markdown notification', async () => {
    const text = await get({
      format: 'markdown',
      title: 'v12 released',
      summary: 'v12 released',
      markdown: '## v12\n- fix login',
      text: 'v12\n- fix login',
    });
    expect(text).toMatch(
      /^v12 released \(delivered\)\n[^]*Format: markdown\nSummary: v12 released\n\nMarkdown:\n## v12\n- fix login\n/,
    );
  });

  it('prints the summary, plain text and canonical markup of a card', async () => {
    const text = await get({
      format: 'card',
      title: 'Deployed',
      summary: 'Deployed',
      text: 'Live\nv12 deployed',
      contentJson: JSON.stringify({
        type: 'Card',
        // Stored trees come back with their keys reordered.
        props: { tone: 'success', status: 'Live' },
        children: [{ type: 'Title', children: ['v12 deployed'] }],
      }),
    });
    expect(text).toContain(
      [
        'Format: card',
        'Summary: Deployed',
        '',
        'Text:',
        'Live',
        'v12 deployed',
        '',
        'Markup:',
        '<Card status="Live" tone="success">',
        '  <Title>v12 deployed</Title>',
        '</Card>',
      ].join('\n'),
    );
  });
});
