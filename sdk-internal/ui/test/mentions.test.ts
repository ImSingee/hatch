/**
 * The rules of a composer's mentions: when an `@` looks one up, and how the
 * places of those picked follow the text as it is edited.
 */
import { describe, expect, it } from 'vitest';
import {
  caretAfterEdit,
  matchMentions,
  mentionQuery,
  moveMentions,
  splitMentions,
  trimMentions,
} from '../src/chat/mentions.ts';

const seeds = { id: 'a1', name: 'Seed Shelf', start: 6 };
const TEXT = 'Check @Seed Shelf now';

describe('mentionQuery', () => {
  const query = (text: string, caret = text.length) =>
    mentionQuery(text, caret, [])?.query ?? null;

  it('looks up what follows an @ that starts a word, spaces included', () => {
    expect(query('@')).toBe('');
    expect(query('Check @seed sh')).toBe('seed sh');
    expect(query('Line\n@se')).toBe('se');
    expect(query('Check @seed later', 11)).toBe('seed');
  });

  it('leaves addresses, other lines and text before the @ alone', () => {
    expect(query('mail avery@example')).toBeNull();
    expect(query('@seed\nthen')).toBeNull();
    expect(query('Check @seed', 6)).toBeNull();
  });

  it('starts anew after a mention, not inside one', () => {
    expect(mentionQuery(TEXT, 17, [seeds])).toBeNull();
    expect(mentionQuery(TEXT, 10, [seeds])).toBeNull();
    expect(mentionQuery(TEXT, 21, [seeds])).toBeNull();
    expect(mentionQuery('Check @Seed Shelf@w', 19, [seeds])).toEqual({
      start: 17,
      end: 19,
      query: 'w',
    });
  });
});

describe('moveMentions', () => {
  it('moves a mention with the text before it', () => {
    expect(moveMentions(TEXT, `Please ${TEXT}`, [seeds])).toEqual([
      { ...seeds, start: 13 },
    ]);
    expect(moveMentions(TEXT, `${TEXT}!`, [seeds])).toEqual([seeds]);
  });

  it('makes one that is edited or cut plain text', () => {
    expect(moveMentions(TEXT, 'Check @Seed Shel now', [seeds])).toEqual([]);
    expect(moveMentions(TEXT, 'Check @Seed big Shelf now', [seeds])).toEqual(
      [],
    );
    expect(moveMentions(TEXT, '', [seeds])).toEqual([]);
  });

  it('keeps the other of two alike when one is deleted', () => {
    const two = [
      { ...seeds, start: 0 },
      { ...seeds, start: 12 },
    ];
    expect(
      moveMentions('@Seed Shelf @Seed Shelf', '@Seed Shelf ', two),
    ).toEqual([two[0]]);
  });
});

it('finds the caret after typing, deleting and pasting', () => {
  expect(caretAfterEdit('ab', 'aXYb')).toBe(3);
  expect(caretAfterEdit('aXYb', 'ab')).toBe(1);
  expect(caretAfterEdit('', '@')).toBe(1);
});

it('matches a name or a detail, in the order given', () => {
  const options = [
    { id: '1', name: 'Seed Shelf', detail: '/stock' },
    { id: '2', name: 'Watering', detail: '/seedlings' },
  ];
  expect(matchMentions(options, ' ').length).toBe(2);
  expect(matchMentions(options, 'SEED').map(({ id }) => id)).toEqual([
    '1',
    '2',
  ]);
  expect(matchMentions(options, 'water').map(({ id }) => id)).toEqual(['2']);
});

it('takes a sent text apart, its white space gone', () => {
  const text = `\n ${TEXT} `;
  const mentions = trimMentions(text, [{ ...seeds, start: 8 }]);
  expect(mentions).toEqual([seeds]);
  expect(splitMentions(TEXT, mentions)).toEqual(['Check ', seeds, ' now']);
});
