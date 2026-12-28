import { afterEach, expect, it, vi } from 'vitest';
import { createChatReader, isGrowing, rowText } from '../app/core/chat-text';
import type { ChatItem } from '../app/core/transcript';

const words = {
  reply: (markdown: string) => markdown.replaceAll('*', ''),
  step: (step: { key: string }) => `step ${step.key}`,
  notice: () => 'Stopped',
  work: () => 'Worked for 5s',
  app: (id: string) => (id === 'a1' ? 'Notes' : null),
};
const say = (item: unknown) => rowText(item as ChatItem, words);

it('says what a chat’s rows show, and nothing of a request for secrets', () => {
  expect(
    say({
      kind: 'user',
      key: 'u',
      text: 'Look at this',
      files: [{ id: null, name: 'plan.pdf' }],
      images: [{ mimeType: 'image/png', data: 'AAAA' }],
    }),
  ).toBe('Look at this\nplan.pdf');
  expect(say({ kind: 'agent', key: 'g', text: 'A **bold** word' })).toBe(
    'A bold word',
  );
  expect(
    say({
      kind: 'ask',
      key: 'q',
      questions: [
        {
          prompt: '**Which**?',
          options: [
            { id: '1', label: 'One' },
            { id: '2', label: 'Two' },
          ],
        },
      ],
    }),
  ).toBe('Which?\nOne\nTwo');
  expect(say({ kind: 'app', key: 'a', appId: 'a1' })).toBe('Notes');
  expect(say({ kind: 'app', key: 'a', appId: 'gone' })).toBe('');
  expect(
    say({
      kind: 'env',
      key: 'e',
      runId: 'r',
      requestId: 'q',
      reason: 'Needs a key',
      entries: [{ key: 'API_KEY', value: 'secret' }],
    }),
  ).toBe('');
});

it('says how long a reply took once it ended', () => {
  const line = (phase: string) => say({ kind: 'work', key: 'w', phase });
  // Its time counts on: what is read of it now is soon wrong.
  expect(line('running')).toBe('');
  expect(line('completed')).toBe('Worked for 5s');
});

it('tells a row that still grows', () => {
  const steps = (state: string) =>
    isGrowing({ kind: 'steps', steps: [{ state }] } as unknown as ChatItem);
  expect(steps('running')).toBe(true);
  expect(steps('done')).toBe(false);
});

afterEach(() => {
  vi.useRealTimers();
});

it('reads all of a chat while a long answer comes, and that one now and then', () => {
  vi.useFakeTimers();
  let long = 0;
  const reader = createChatReader({
    ...words,
    reply(markdown) {
      // A long answer takes more than one part's time by itself.
      const comes = markdown.startsWith('Long');
      if (comes) long += 1;
      vi.advanceTimersByTime(comes ? 20 : 5);
      return markdown;
    },
  });
  const items = [
    ...Array.from({ length: 6 }, (_, at) => ({
      kind: 'agent',
      key: `m${at}`,
      text: `Answer ${at}`,
    })),
    { kind: 'agent', key: 'last', text: 'Long', streaming: true },
  ] as unknown as ChatItem[];

  let reading = reader.read(items);
  expect(reading.live).toEqual({ last: 'Long' });
  for (let part = 0; part < 6 && reading.more === 0; part += 1)
    reading = reader.read(items);
  expect(Object.keys(reading.texts)).toHaveLength(6);
  expect(reading.live).toEqual({ last: 'Long' });
  expect(long).toBe(1);

  // It grew in the meantime: the rest is read when that is due.
  const grown = [
    ...items.slice(0, -1),
    { ...items.at(-1)!, text: 'Long and longer' },
  ] as ChatItem[];
  reading = reader.read(grown);
  expect(reading.live).toEqual({ last: 'Long' });
  expect(reading.more).toBeGreaterThan(0);
  vi.advanceTimersByTime(reading.more!);
  reading = reader.read(grown);
  expect(reading).toMatchObject({
    live: { last: 'Long and longer' },
    more: null,
  });
});

it('keeps what it read while every event makes the messages anew', () => {
  vi.useFakeTimers();
  let reads = 0;
  const reader = createChatReader({
    ...words,
    step: ({ key }) => {
      reads += 1;
      vi.advanceTimersByTime(5);
      return `step ${key}`;
    },
  });
  // Rows read again each time they are made, so each pass runs out of time.
  const made = () =>
    Array.from({ length: 12 }, (_, at) => ({
      kind: 'steps',
      key: `a${at}`,
      steps: [{ key: `${at}`, state: 'done' }],
    })) as unknown as ChatItem[];
  let reading = reader.read(made());
  let seen = 0;
  for (let part = 0; part < 12 && reading.more === 0; part += 1) {
    reading = reader.read(made());
    const now = Object.keys(reading.texts).length;
    expect(now).toBeGreaterThan(seen);
    seen = now;
  }
  expect(seen).toBe(12);
  // Nothing new to say: no hurry, and none of it is lost.
  reads = 0;
  reading = reader.read(made());
  expect(Object.keys(reading.texts)).toHaveLength(12);
  expect(reads).toBeLessThan(12);
  expect(reading.more).toBeGreaterThan(100);
  // A message that is gone is not kept.
  expect(reader.read(made().slice(1)).texts).not.toHaveProperty('a0');
});

it('comes to an end with many Apps, and reads a new name', () => {
  vi.useFakeTimers();
  let name = 'App';
  const reader = createChatReader({
    ...words,
    app: (id) => {
      vi.advanceTimersByTime(5);
      return `${name} ${id}`;
    },
  });
  const items = Array.from({ length: 12 }, (_, at) => ({
    kind: 'app',
    key: `a${at}`,
    appId: `${at}`,
  })) as unknown as ChatItem[];
  const readAll = () => {
    let reading = reader.read(items);
    for (let part = 0; part < 20 && reading.more === 0; part += 1)
      reading = reader.read(items);
    expect(reading.more).toBeNull();
    return reading.texts;
  };
  expect(readAll()).toMatchObject({ a0: 'App 0', a11: 'App 11' });
  name = 'Notes';
  reader.renamed('0');
  expect(readAll()).toMatchObject({ a0: 'Notes 0', a11: 'App 11' });
});
