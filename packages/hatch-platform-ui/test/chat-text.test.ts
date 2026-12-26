import { expect, it } from 'vitest';
import { isGrowing, rowText } from '../app/core/chat-text';
import type { ChatItem } from '../app/core/transcript';

const words = {
  reply: (markdown: string) => markdown.replaceAll('*', ''),
  step: (step: { key: string }) => `step ${step.key}`,
  notice: () => 'Stopped',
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
      questions: [{ prompt: 'Which?', options: [{ id: '1', label: 'One' }] }],
    }),
  ).toBe('Which?\nOne');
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

it('tells a row that still grows', () => {
  const steps = (state: string) =>
    isGrowing({ kind: 'steps', steps: [{ state }] } as unknown as ChatItem);
  expect(steps('running')).toBe(true);
  expect(steps('done')).toBe(false);
});
