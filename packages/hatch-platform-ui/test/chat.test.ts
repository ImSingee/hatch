/**
 * A chat's rows: the stored transcript, a live reply folded from its event
 * stream across reconnects, the open question, and what the instance's
 * Connect JSON leaves out.
 */
import { describe, expect, it } from 'vitest';
import {
  SseParser,
  initialStreamState,
  readEventStream,
  reduceStreamEvent,
  streamRunEvents,
} from '../app/core/stream';
import type { AgentStreamEvent, StreamState } from '../app/core/stream';
import { stepOutput, stepTarget } from '../app/core/steps';
import { liveItems, replySaved, storedItems } from '../app/core/transcript';
import { workDuration } from '../app/core/work';
import {
  readSessionDetail,
  readSessionPage,
  withoutRefusedLevel,
} from '../app/core/types';
import type { JsonValue } from '../app/core/types';
import { UiError } from '../app/core/errors';
import { formatAttachmentPrompt } from '../../../src/agent/attachments';

function fold(events: AgentStreamEvent[], from = initialStreamState()) {
  return events.reduce<StreamState>(
    (state, event, index) =>
      reduceStreamEvent(state, { seq: from.lastSeq + index + 1, event }),
    from,
  );
}

function sse(packets: { seq: number; event: AgentStreamEvent }[]): string {
  return packets
    .map((packet) => `data: ${JSON.stringify(packet)}\n\n`)
    .join('');
}

function response(body: string, chunk = 7): Response {
  const bytes = new TextEncoder().encode(body);
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let index = 0; index < bytes.length; index += chunk)
          controller.enqueue(bytes.slice(index, index + chunk));
        controller.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

const ask: AgentStreamEvent = {
  type: 'ask',
  askId: 'a1',
  questions: [
    {
      id: 'q1',
      prompt: 'Which **platforms**?',
      allowMultiple: false,
      options: [
        { id: 'o1', label: 'Phone' },
        { id: 'o2', label: 'Desktop' },
      ],
    },
  ],
};

describe('live reply', () => {
  it('names the file a running call works on, before there is any output', () => {
    const details = {
      path: 'plan.ts',
      relativePath: 'app/plan.ts',
      absolutePath: '/work/app/plan.ts',
    };
    const args = { path: 'plan.ts' };
    const running = fold([
      { type: 'assistant_start' },
      { type: 'tool_start', id: 't1', name: 'read_file', args, details },
    ]);
    const ended = fold(
      [
        {
          type: 'tool_end',
          id: 't1',
          name: 'read_file',
          isError: false,
          output: 'beds',
        },
      ],
      running,
    );
    const step = (state: typeof running) => {
      const row = liveItems('r1', state, new Set()).at(-1);
      const first = row?.kind === 'steps' ? row.steps[0] : undefined;
      if (first?.kind !== 'tool') throw new Error('No step');
      return first;
    };
    const target = (state: typeof running) =>
      stepTarget('read_file', args, step(state).result)?.value;
    expect(target(running)).toBe('app/plan.ts');
    expect(target(ended)).toBe('app/plan.ts');
    expect(
      stepOutput('read_file', args, step(running).result, false),
    ).toBeUndefined();
  });

  it('streams text, steps and a question into rows that keep their keys and kinds', () => {
    const early = fold([
      { type: 'assistant_start' },
      { type: 'text', delta: 'Let me ' },
    ]);
    const later = fold(
      [
        { type: 'text', delta: 'check.' },
        { type: 'tool_start', id: 't1', name: 'ask', args: {} },
        ask,
      ],
      early,
    );
    const first = liveItems('r1', early, new Set());
    const rows = liveItems('r1', later, new Set());
    expect(first).toMatchObject([
      { kind: 'work', key: 'work/r1/0', phase: 'running', now: 'writing' },
      { kind: 'agent', key: 'r1:agent/0', text: 'Let me ', streaming: true },
    ]);
    expect(rows).toEqual([
      {
        kind: 'work',
        key: 'work/r1/0',
        phase: 'running',
        timing: null,
        steps: 1,
        now: 'waiting',
        open: true,
        choice: 'work/r1/0:live',
      },
      {
        kind: 'agent',
        key: 'r1:agent/0',
        text: 'Let me check.',
        streaming: false,
      },
      {
        kind: 'steps',
        key: 'r1:steps/1',
        steps: [
          {
            kind: 'tool',
            key: 'call/t1',
            name: 'ask',
            purpose: null,
            label: null,
            state: 'running',
            args: {},
            result: null,
          },
        ],
      },
      {
        kind: 'ask',
        key: 'r1:ask/a1',
        askId: 'a1',
        questions: (ask as { questions: unknown }).questions,
        answered: false,
      },
    ]);
    expect(liveItems('r1', later, new Set(['a1'])).at(-1)).toMatchObject({
      answered: true,
    });
    // The run took the answer: the question goes, the step ends.
    const answered = fold(
      [
        { type: 'ask_answered', askId: 'a1' },
        { type: 'tool_end', id: 't1', name: 'ask', isError: false },
        { type: 'text', delta: 'Thanks.' },
        { type: 'done' },
      ],
      later,
    );
    const after = liveItems('r1', answered, new Set());
    // Only the answer stays: the work before it is under its line.
    expect(after.map((row) => row.kind)).toEqual(['work', 'agent']);
    // A thread keeps a row's kind by its key: the reply after the question
    // must not take the question's key.
    const kinds = new Map(rows.map((row) => [row.key, row.kind]));
    for (const row of after)
      expect(kinds.get(row.key) ?? row.kind).toBe(row.kind);
    expect(after.map((row) => row.key)).not.toContain('r1:ask/a1');
    expect(answered.terminal).toBe('done');
  });

  it('replays from the last event it showed without repeating one', () => {
    const state = fold([
      { type: 'assistant_start' },
      { type: 'text', delta: 'Hello' },
    ]);
    // A reconnect after seq 2 that also resends seq 2.
    const resumed = [
      { seq: 2, event: { type: 'text', delta: 'Hello' } },
      { seq: 3, event: { type: 'text', delta: ' there' } },
    ] as const;
    const next = resumed.reduce(
      (current, packet) => reduceStreamEvent(current, packet),
      state,
    );
    expect(next.text).toBe('Hello there');
    expect(next.lastSeq).toBe(3);
  });

  it('says how a reply that was stopped, failed or cut short ended', () => {
    const stopped = fold([
      { type: 'text', delta: 'Wor' },
      { type: 'cancelled' },
    ]);
    expect(liveItems('r', stopped, new Set())).toMatchObject([
      { kind: 'work', phase: 'cancelled' },
      { kind: 'agent', text: 'Wor' },
    ]);
    expect(
      liveItems(
        'r',
        fold([{ type: 'error', message: 'Out of credit' }]),
        new Set(),
      ),
    ).toMatchObject([
      { kind: 'work', phase: 'failed', open: null },
      {
        kind: 'notice',
        key: 'r:notice/end',
        notice: 'failed',
        detail: 'Out of credit',
      },
    ]);
    expect(
      liveItems(
        'r',
        fold([
          { type: 'text', delta: 'Long' },
          { type: 'done', stopReason: 'length' },
        ]),
        new Set(),
      ).at(-1),
    ).toMatchObject({ notice: 'cut_short' });
    // A tool still running when the run ended did not finish.
    const cut = fold([
      { type: 'tool_start', id: 't', name: 'bash', args: {} },
      { type: 'cancelled' },
    ]);
    expect(liveItems('r', cut, new Set())[1]).toMatchObject({
      steps: [{ kind: 'tool', name: 'bash', state: 'failed' }],
    });
  });

  it('shows that it thinks whenever nothing else shows it works', () => {
    const call = { id: 't1', name: 'bash' };
    const at = (events: AgentStreamEvent[]) => {
      const rows = liveItems('r', fold(events), new Set());
      const line = rows[0];
      const last = rows.at(-1);
      return {
        now: line.kind === 'work' && line.now,
        step: last?.kind === 'steps' ? last.steps.at(-1) : null,
      };
    };
    const thinks = (key: string, text = '') => ({
      kind: 'thinking',
      key,
      text,
      state: 'running',
    });
    // Before its first word, in the row that word's thinking will take.
    expect(at([]).step).toEqual(thinks('r:0'));
    expect(at([{ type: 'thinking', delta: '\n' }]).step).toEqual(thinks('r:0'));
    expect(at([{ type: 'thinking', delta: 'Hm' }]).step).toEqual(
      thinks('r:0', 'Hm'),
    );
    const ran: AgentStreamEvent[] = [
      { type: 'tool_start', ...call, args: {} },
      { type: 'tool_end', ...call, isError: false },
    ];
    expect(at(ran.slice(0, 1)).now).toMatchObject({ key: 'call/t1' });
    expect(at(ran)).toEqual({ now: 'thinking', step: thinks('r:1') });
    expect(at([...ran, { type: 'text', delta: 'Done.' }])).toEqual({
      now: 'writing',
      step: null,
    });
    // The next message has not begun.
    expect(
      at([
        ...ran,
        { type: 'text', delta: 'Next.' },
        { type: 'assistant_start' },
      ]),
    ).toEqual({ now: 'thinking', step: thinks('r:2') });
  });

  it('gives a compaction no key a step of another kind had', () => {
    const kinds = new Map<string, string>();
    const see = (state: ReturnType<typeof fold>) => {
      for (const row of liveItems('r', state, new Set()))
        for (const { key, kind } of [
          row,
          ...(row.kind === 'steps' ? row.steps : []),
        ])
          expect(kinds.get(key) ?? kind).toBe(kind);
      for (const row of liveItems('r', state, new Set()))
        for (const { key, kind } of [
          row,
          ...(row.kind === 'steps' ? row.steps : []),
        ])
          kinds.set(key, kind);
    };
    // First in the run, then between a tool and the next words: each time
    // the row before said that the run thinks.
    const events: AgentStreamEvent[] = [
      {
        type: 'compact',
        reason: 'threshold',
        phase: 'start',
        tokensBefore: 182_400,
      },
      {
        type: 'compact',
        reason: 'threshold',
        phase: 'done',
        tokensAfter: 41_000,
      },
      { type: 'assistant_start' },
      { type: 'tool_start', id: 't1', name: 'bash', args: {} },
      { type: 'tool_end', id: 't1', name: 'bash', isError: false },
      {
        type: 'compact',
        reason: 'threshold',
        phase: 'start',
        tokensBefore: 190_000,
      },
      { type: 'compact', reason: 'threshold', phase: 'failed' },
      { type: 'thinking', delta: 'Hm' },
      { type: 'text', delta: 'Done.' },
    ];
    for (let end = 0; end <= events.length; end += 1)
      see(fold(events.slice(0, end)));
    expect([...kinds.values()].filter((kind) => kind === 'compaction')).toEqual(
      ['compaction', 'compaction'],
    );
  });

  it('folds away neither what asks the user nor why a reply failed', () => {
    const step: AgentStreamEvent[] = [
      { type: 'text', delta: 'Let me check.' },
      { type: 'tool_start', id: 't1', name: 'bash', args: {} },
    ];
    const kinds = (events: AgentStreamEvent[], choice: 'live' | 'ended') =>
      liveItems('r', fold([...step, ...events]), new Set(), null, {
        [`work/r/0:${choice}`]: false,
      }).map((row) => row.kind);
    expect(kinds([ask], 'live')).toEqual(['work', 'ask']);
    expect(
      kinds(
        [
          {
            type: 'env_request',
            requestId: 'e1',
            reason: 'To order seeds.',
            variables: [{ key: 'SEED_API_KEY', description: '', secret: true }],
          },
        ],
        'live',
      ),
    ).toEqual(['work', 'env']);
    // The words before the call are its last text, so its answer.
    expect(
      kinds([{ type: 'error', message: 'Out of credit' }], 'ended'),
    ).toEqual(['work', 'agent', 'steps', 'notice']);
    expect(
      liveItems(
        'r',
        fold([step[1], { type: 'error', message: 'Out of credit' }]),
        new Set(),
        null,
        { 'work/r/0:ended': false },
      ).map((row) => row.kind),
    ).toEqual(['work', 'notice']);
  });

  it('keeps two texts with a blank thought between them apart', () => {
    const live = liveItems(
      'r',
      fold([
        { type: 'text', delta: 'Let me check the beds.' },
        { type: 'thinking', delta: '\n\n' },
        { type: 'text', delta: 'All are watered.' },
        { type: 'done' },
      ]),
      new Set(),
    );
    const saved = storedItems([
      { role: 'user', content: [{ type: 'text', text: 'Beds?' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Let me check the beds.' },
          { type: 'thinking', thinking: '\n\n' },
          { type: 'text', text: 'All are watered.' },
        ],
      },
    ]).slice(1);
    for (const rows of [live, saved])
      expect(rows).toMatchObject([
        { kind: 'work', open: false },
        { kind: 'agent', text: 'All are watered.' },
      ]);
  });

  it('names a message it took in the same live and saved', () => {
    const run = {
      id: 'r',
      status: 'completed' as const,
      userTurn: 0,
      startedAt: '2026-12-07T09:00:00.000Z',
      completedAt: '2026-12-07T09:01:00.000Z',
      error: null,
    };
    const opened = (rows: ReturnType<typeof liveItems>) =>
      rows.flatMap((row) =>
        row.kind === 'user' ? [[row.text, row.choice]] : [],
      );
    const live = opened(
      liveItems(
        'r',
        fold([
          { type: 'text', delta: 'Half.' },
          { type: 'user_message', pendingId: 'p1', text: 'Shorter.' },
          { type: 'text', delta: 'Short.' },
          { type: 'user_message', pendingId: 'p2', text: 'Longer.' },
        ]),
        new Set(),
      ),
    );
    const say = (role: string, text: string) => ({
      role,
      content: [{ type: 'text', text }],
    });
    const saved = opened(
      storedItems(
        [
          say('user', 'Beds?'),
          say('assistant', 'Half.'),
          say('steered', 'Shorter.'),
          say('assistant', 'Short.'),
          say('steered', 'Longer.'),
        ],
        [run],
      ),
    );
    expect(saved.slice(1)).toEqual(live);
    expect(new Set(saved.map(([, choice]) => choice)).size).toBe(3);
  });

  it('frames the work before and after a message it took in apart', () => {
    const state = fold([
      { type: 'tool_start', id: 't1', name: 'bash', args: {} },
      { type: 'tool_end', id: 't1', name: 'bash', isError: false },
      { type: 'text', delta: 'Half.' },
      {
        type: 'user_message',
        pendingId: 'p1',
        text: 'Shorter.',
        injectedAt: '2026-12-07T09:00:20.000Z',
      },
      { type: 'text', delta: 'Short.' },
    ]);
    const began = Date.parse('2026-12-07T09:00:00.000Z');
    const timing = { startedAt: began, endedAt: null };
    expect(liveItems('r', state, new Set(), timing)).toMatchObject([
      {
        key: 'work/r/0',
        phase: 'completed',
        timing: { startedAt: began, endedAt: began + 20_000 },
        steps: 1,
        open: false,
      },
      { kind: 'agent', text: 'Half.' },
      { kind: 'user', text: 'Shorter.' },
      {
        key: 'work/r/1',
        phase: 'running',
        timing: { startedAt: began + 20_000, endedAt: null },
        open: true,
      },
      { kind: 'agent', text: 'Short.' },
    ]);
  });

  it('reads a stream split anywhere, and refuses a gap', async () => {
    const packets = [
      { seq: 1, event: { type: 'assistant_start' } },
      { seq: 2, event: { type: 'text', delta: 'Grüße 👋' } },
      { seq: 3, event: { type: 'done' } },
    ] as { seq: number; event: AgentStreamEvent }[];
    const seen: number[] = [];
    const result = await streamRunEvents(
      response(`: hi\n\n${sse(packets)}`, 3),
      {
        onEvent: (packet) => seen.push(packet.seq),
      },
    );
    expect(result).toEqual({ reason: 'terminal', lastSeq: 3 });
    expect(seen).toEqual([1, 2, 3]);
    const parsed: string[] = [];
    const parser = new SseParser((data) => parsed.push(data));
    const text = new TextEncoder().encode('data: a\r\ndata: b\r\n\r\n');
    for (const byte of text) parser.push(new Uint8Array([byte]));
    expect(parsed).toEqual(['a\nb']);
    await expect(
      streamRunEvents(response(sse([packets[0], packets[2]])), {
        onEvent: () => undefined,
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
    // A connection that closes before the end resumes from its last event.
    expect(
      await streamRunEvents(response(sse(packets.slice(0, 2))), {
        onEvent: () => undefined,
      }),
    ).toEqual({ reason: 'disconnected', lastSeq: 2 });
  });

  it('lets go of a body that is not an event stream', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      // A proxy's page that never ends.
      cancel: () => {
        cancelled = true;
      },
    });
    await expect(
      readEventStream(
        new Response(body, { headers: { 'content-type': 'text/html' } }),
        {
          idleTimeoutMs: 1_000,
          idleMessage: 'Idle.',
          brokenMessage: 'Broken.',
          onData: () => undefined,
        },
      ),
    ).rejects.toMatchObject({ code: 'invalid_response' });
    expect(cancelled).toBe(true);
  });
});

const NOTES = { id: 'f1', name: 'notes.txt', mimeType: 'text/plain', size: 12 };

describe('stored transcript', () => {
  const messages: JsonValue[] = [
    {
      role: 'user',
      content: [
        {
          type: 'text',
          // As the instance stores it: the text, then the note its files add.
          text: formatAttachmentPrompt('Plan a trip planner', [NOTES]),
        },
      ],
      attachments: [NOTES],
    },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Hmm' },
        { type: 'toolCall', id: 'c1', name: 'read', arguments: {} },
        {
          type: 'toolCall',
          id: 'c2',
          name: 'run_command',
          arguments: { purpose: ' Run\n the tests ', command: 'pnpm test' },
        },
      ],
      stopReason: 'toolUse',
    },
    { role: 'toolResult', toolCallId: 'c1', toolName: 'read', isError: false },
    {
      role: 'toolResult',
      toolCallId: 'c2',
      toolName: 'run_command',
      isError: true,
    },
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'Here is a **plan**.' }],
      stopReason: 'length',
    },
    {
      role: 'user',
      content: [{ type: 'text', text: 'stored' }],
      composerContent: [
        { type: 'text', text: 'Change ' },
        { type: 'app', id: 'app1', name: 'Trips', slug: 'trips' },
      ],
    },
  ];

  it('shows messages, joined steps, files and mentions', () => {
    expect(storedItems(messages)).toEqual([
      {
        kind: 'user',
        key: 'm:user/0',
        text: 'Plan a trip planner',
        mentions: [],
        files: [{ id: NOTES.id, name: 'notes.txt' }],
        images: [],
        choice: 'm:user/0',
      },
      // Cut short, so its work stays open.
      {
        kind: 'work',
        key: 'work/m1/0',
        phase: 'incomplete',
        timing: null,
        steps: 2,
        now: null,
        open: true,
        choice: 'work/m1/0:ended',
      },
      {
        kind: 'steps',
        key: 'm:steps/1.0',
        steps: [
          { kind: 'thinking', key: 'm:1.0', text: 'Hmm', state: 'done' },
          {
            kind: 'tool',
            key: 'call/c1',
            name: 'read',
            purpose: null,
            label: null,
            state: 'done',
            args: {},
            result: { isError: false, text: '', details: undefined },
          },
          // What the command is for, to show in place of its tool.
          {
            kind: 'tool',
            key: 'call/c2',
            name: 'run_command',
            purpose: 'Run the tests',
            label: null,
            state: 'failed',
            args: { purpose: ' Run\n the tests ', command: 'pnpm test' },
            result: { isError: true, text: '', details: undefined },
          },
        ],
      },
      {
        kind: 'agent',
        key: 'm:agent/4.0',
        text: 'Here is a **plan**.',
        streaming: false,
      },
      {
        kind: 'notice',
        key: 'm:notice/4.end',
        notice: 'cut_short',
        detail: null,
      },
      {
        kind: 'user',
        key: 'm:user/5',
        text: 'Change @Trips',
        mentions: [{ id: 'app1', name: 'Trips', slug: 'trips', start: 7 }],
        files: [],
        images: [],
        choice: 'm:user/5',
      },
    ]);
  });

  it('says why a run that saved no reply ended', () => {
    const run = (userTurn: number, status: 'failed' | 'completed') => ({
      id: `r${userTurn}`,
      status,
      userTurn,
      startedAt: '2026-12-07T09:00:00.000Z',
      completedAt: '2026-12-07T09:01:00.000Z',
      error: status === 'failed' ? 'The Runner went away.' : null,
    });
    // Turn 0 has its reply; turn 1's run failed before saving one.
    const rows = storedItems(messages, [run(0, 'failed'), run(1, 'failed')]);
    expect(rows.filter((row) => row.kind === 'notice').at(-1)).toEqual({
      kind: 'notice',
      key: 'm:notice/5.run',
      notice: 'failed',
      detail: 'The Runner went away.',
    });
    expect(rows.at(-1)?.key).toBe('m:notice/5.run');
    expect(rows.some((row) => row.key === 'm:notice/0.run')).toBe(false);
    expect(
      storedItems(messages, [run(1, 'completed')]).some(
        (row) => row.key === 'm:notice/5.run',
      ),
    ).toBe(false);
  });

  it('says a turn failed only while its latest run did, and not twice', () => {
    const run = (
      id: string,
      status: 'failed' | 'interrupted' | 'running',
      minute: number,
    ) => ({
      id,
      status,
      userTurn: 1,
      startedAt: `2026-12-07T09:0${minute}:00.000Z`,
      completedAt: null,
      error: `${id} failed.`,
    });
    const notices = (rows: ReturnType<typeof storedItems>) =>
      rows.filter((row) => row.key === 'm:notice/5.run');
    // The retry failed too: its error is the one shown.
    expect(
      notices(
        storedItems(messages, [run('r2', 'failed', 2), run('r1', 'failed', 1)]),
      ),
    ).toMatchObject([{ notice: 'failed', detail: 'r2 failed.' }]);
    // A retry is working: the old failure is gone.
    expect(
      notices(
        storedItems(messages, [
          run('r1', 'failed', 1),
          run('r2', 'running', 2),
        ]),
      ),
    ).toEqual([]);
    // The live reply shows how its own run ended.
    expect(
      notices(storedItems(messages, [run('r1', 'interrupted', 1)], 'r1')),
    ).toEqual([]);
  });

  it('puts a failure under the message that started its turn', () => {
    // Turn 0 took a steered message; turn 1's run failed before replying.
    const steered: JsonValue[] = [
      { role: 'user', content: [{ type: 'text', text: 'Plan it.' }] },
      {
        role: 'user',
        steered: true,
        content: [{ type: 'text', text: 'Shorter.' }],
      },
      { role: 'assistant', content: [{ type: 'text', text: 'Planned.' }] },
      { role: 'user', content: [{ type: 'text', text: 'Build it.' }] },
    ];
    const rows = storedItems(steered, [
      {
        id: 'r1',
        status: 'failed',
        userTurn: 1,
        startedAt: '2026-12-07T09:00:00.000Z',
        completedAt: null,
        error: 'No Runner.',
      },
    ]);
    expect(rows.map((row) => row.key)).toEqual([
      'm:user/0',
      'm:user/1',
      'm:agent/2.0',
      'm:user/3',
      'work/r1/0',
      'm:notice/3.run',
    ]);
  });

  const saved = (content: JsonValue[], stopReason = 'stop'): JsonValue[] => [
    { role: 'user', content: 'Water the beds.' },
    { role: 'assistant', content, stopReason },
  ];
  const ended = (
    status: 'completed' | 'cancelled' | 'interrupted',
    error: string | null = null,
  ) => ({
    id: 'r1',
    status,
    userTurn: 0,
    startedAt: '2026-12-07T09:00:00.000Z',
    completedAt: '2026-12-07T09:01:12.000Z',
    error,
  });

  it('folds the work of a finished reply away, all but its answer', () => {
    const reply = saved([
      { type: 'text', text: 'Let me look.' },
      { type: 'toolCall', id: 't1', name: 'bash', arguments: {} },
      { type: 'text', text: 'All ' },
      { type: 'text', text: 'watered.' },
    ]);
    const rows = storedItems(reply, [ended('completed')]);
    expect(rows.slice(1)).toMatchObject([
      { kind: 'work', key: 'work/r1/0', steps: 1, open: false },
      // The parts of one message's text are one text, as they streamed.
      { kind: 'agent', text: 'All watered.' },
    ]);
    const line = rows[1];
    if (line.kind !== 'work' || !line.timing) throw new Error('No line');
    expect(workDuration(line.timing.endedAt! - line.timing.startedAt)).toBe(
      '1m 12s',
    );
    const open = { [line.choice]: true };
    expect(
      storedItems(reply, [ended('completed')], null, open).map(
        (row) => row.kind,
      ),
    ).toEqual(['user', 'work', 'agent', 'steps', 'agent']);
    // A reply that is its answer alone has nothing to fold; without a run
    // to time it, it needs no line.
    const short = saved([{ type: 'text', text: 'Yes.' }]);
    expect(storedItems(short, [ended('completed')])[1]).toMatchObject({
      kind: 'work',
      open: null,
    });
    expect(storedItems(short).map((row) => row.kind)).toEqual([
      'user',
      'agent',
    ]);
  });

  it('tells a reply the user stopped from one that broke off', () => {
    const partial = saved([{ type: 'text', text: 'Half' }], 'aborted');
    expect(storedItems(partial, [ended('cancelled')]).slice(1)).toMatchObject([
      { phase: 'cancelled' },
      { kind: 'agent' },
    ]);
    // An interrupted run saves its reply as aborted too.
    expect(
      storedItems(partial, [ended('interrupted', 'No Runner.')]).slice(1),
    ).toMatchObject([
      { phase: 'failed' },
      { kind: 'agent' },
      { notice: 'failed', detail: 'No Runner.' },
    ]);
    expect(
      storedItems(saved([{ type: 'text', text: 'I will' }], 'toolUse')).at(-1),
    ).toMatchObject({ notice: 'ended_before_tools' });
    // Stopped before it said anything.
    expect(
      storedItems(partial.slice(0, 1), [ended('cancelled')])[1],
    ).toMatchObject({ kind: 'work', phase: 'cancelled', open: null });
  });

  it('leaves out what is saved of a reply that shows live', () => {
    const partial = saved([{ type: 'text', text: 'Half' }]);
    expect(storedItems(partial, [ended('completed')], 'r1')).toHaveLength(1);
  });

  it('counts a compaction as a step, with its summary', () => {
    const rows = storedItems(
      [
        { role: 'user', content: 'Go on.' },
        {
          role: 'compactionSummary',
          summary: ' Beds were planned. ',
          tokensBefore: 120_000,
        },
        { role: 'assistant', content: [{ type: 'text', text: 'Going.' }] },
      ],
      [],
      null,
      { 'work/m1/0:ended': true },
    );
    expect(rows.slice(1)).toMatchObject([
      { kind: 'work', steps: 1 },
      {
        steps: [
          {
            kind: 'compaction',
            state: 'done',
            before: 120_000,
            summary: 'Beds were planned.',
          },
        ],
      },
      { kind: 'agent' },
    ]);
  });

  it('knows when a turn’s reply is saved, past steered messages', () => {
    expect(replySaved(messages, 0)).toBe(true);
    expect(replySaved(messages, 1)).toBe(false);
    expect(
      replySaved(
        [
          { role: 'user', content: 'a' },
          { role: 'user', content: 'steer', steered: true },
          { role: 'assistant', content: [] },
        ],
        0,
      ),
    ).toBe(true);
  });
});

describe('instance answers', () => {
  it('fills in what Connect JSON leaves out', () => {
    expect(
      readSessionDetail({
        session: {
          id: 'c1',
          title: 'Trip planner',
          updatedAt: '2026-12-07T05:57:44.940Z',
          pending: {},
        },
      }),
    ).toEqual({
      id: 'c1',
      title: 'Trip planner',
      appIds: [],
      providerId: null,
      runnerId: null,
      modelId: null,
      thinkingLevel: null,
      updatedAt: '2026-12-07T05:57:44.940Z',
      messages: [],
      activeRun: null,
      runs: [],
      pending: { paused: false, messages: [] },
      retry: null,
      serverTime: null,
    });
    // A tray and an automatic retry, with their defaults left out.
    expect(
      readSessionDetail({
        session: {
          id: 'c1',
          updatedAt: '2026-12-07T05:57:44.940Z',
          pending: {
            messages: [
              { id: 'p1', content: [{ type: 'text', text: 'Water them.' }] },
              {
                id: 'p2',
                mode: 'steer',
                status: 'sending',
                text: 'Label them.',
                content: [
                  { type: 'text', text: 'Label them.' },
                  { type: 'image', mimeType: 'image/png' },
                ],
                images: [{ mimeType: 'image/png' }],
                attachments: [{ id: 'f1', name: 'jars.csv' }],
              },
              // A state this UI does not know is not editable.
              { id: 'p3', status: 'parked', content: [] },
            ],
          },
          retry: { runId: 'r1', maxAttempts: 3, nextRetryAt: 'soon' },
          serverTime: '2026-12-07T05:58:00.000Z',
        },
      }),
    ).toMatchObject({
      pending: {
        paused: false,
        messages: [
          {
            id: 'p1',
            mode: 'queue',
            status: 'pending',
            content: [{ type: 'text', text: 'Water them.' }],
            text: '',
            images: 0,
            files: [],
          },
          {
            id: 'p2',
            mode: 'steer',
            status: 'sending',
            text: 'Label them.',
            images: 1,
            files: ['jars.csv'],
          },
          { id: 'p3', status: 'claimed' },
        ],
      },
      retry: {
        runId: 'r1',
        userTurn: 0,
        attempt: 0,
        maxAttempts: 3,
        // A time it cannot read is no time.
        nextRetryAt: null,
        waitingForRunner: false,
      },
      serverTime: '2026-12-07T05:58:00.000Z',
    });
    expect(
      readSessionDetail({
        session: {
          id: 'c1',
          updatedAt: '2026-12-07T05:57:44.940Z',
          activeRun: {
            id: 'r1',
            status: 'blocked',
            startedAt: '2026-12-07T05:57:44.940Z',
            pendingAsk: {
              askId: 'a1',
              // An empty prompt and label are left out, as proto defaults.
              questions: [{ id: 'q1', options: [{ id: 'o1' }] }],
            },
          },
          runs: [
            {
              id: 'r1',
              status: 'blocked',
              startedAt: '2026-12-07T05:57:44.940Z',
            },
          ],
        },
      }).activeRun,
    ).toMatchObject({
      userTurn: null,
      answeredAskId: null,
      pendingEnvRequest: null,
      pendingAsk: {
        askId: 'a1',
        questions: [
          {
            id: 'q1',
            prompt: '',
            allowMultiple: false,
            options: [{ id: 'o1', label: '' }],
          },
        ],
      },
    });
    expect(readSessionPage({})).toEqual({ sessions: [], nextCursor: null });
    expect(
      readSessionPage({
        sessions: [
          {
            id: 'c1',
            updatedAt: '2026-12-07T05:57:44.940Z',
            activity: 'archived',
          },
        ],
      }).sessions[0],
    ).toMatchObject({
      title: '',
      messageCount: 0,
      appIds: [],
      activity: 'idle',
    });
    for (const bad of [
      { sessions: [{ id: 'c1' }] },
      { sessions: [{ id: '', updatedAt: '2026-12-07T05:57:44.940Z' }] },
      { sessions: {} },
    ])
      expect(() => readSessionPage(bad)).toThrow(UiError);
  });
});

describe('a user message', () => {
  it('shows what was typed, dropping only the note its files added', () => {
    const typed =
      'Explain this XML:\n<hatch_attachments>literal</hatch_attachments>';
    const texts = storedItems([
      { role: 'user', content: [{ type: 'text', text: typed }] },
      {
        role: 'user',
        content: [
          { type: 'text', text: formatAttachmentPrompt(typed, [NOTES]) },
        ],
        attachments: [NOTES],
      },
      {
        role: 'user',
        content: [{ type: 'text', text: 'ignored' }],
        composerContent: [{ type: 'text', text: typed }],
      },
    ]).flatMap((item) => (item.kind === 'user' ? [item.text] : []));
    expect(texts).toEqual([typed, typed, typed]);
  });
});

describe('a run that ends', () => {
  it('closes a compaction it left open as not finished', () => {
    const state = fold([
      { type: 'assistant_start' },
      {
        type: 'compact',
        reason: 'threshold',
        phase: 'start',
        tokensBefore: 90,
      },
      { type: 'cancelled' },
    ]);
    expect(state.blocks).toEqual([
      { kind: 'compact', status: 'failed', before: 90, after: null },
    ]);
  });
});

it('drops the level the instance refused, not one picked since', () => {
  const model = { providerId: 'p1', modelId: 'm1' };
  const refused = { ...model, thinkingLevel: 'max' as const };
  expect(withoutRefusedLevel(refused, refused)).toEqual(model);
  const since = { ...model, thinkingLevel: 'low' as const };
  expect(withoutRefusedLevel(since, refused)).toEqual(since);
  const other = { ...refused, modelId: 'm2' };
  expect(withoutRefusedLevel(other, refused)).toEqual(other);
  expect(withoutRefusedLevel(null, refused)).toBeNull();
});
