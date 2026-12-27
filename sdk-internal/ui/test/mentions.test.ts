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
  trimMentioned,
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

  it('keeps neither of two names alike when it cannot tell which one went', () => {
    const two = [
      { id: 'a1', name: 'Same', start: 0 },
      { id: 'a2', name: 'Same', start: 6 },
    ];
    expect(moveMentions('@Same @Same now', '@Same now', two)).toEqual([]);
    // One App named twice is the same App, whichever went.
    const twice = two.map((mention) => ({ ...mention, id: 'a1' }));
    expect(moveMentions('@Same @Same now', '@Same now', twice)).toEqual([
      twice[0],
    ]);
    // Three in a row: the first two could each be the one after it.
    const three = [...two, { id: 'a3', name: 'Same', start: 12 }];
    const [one, less] = ['@Same @Same @Same now', '@Same @Same now'];
    expect(moveMentions(one, less, three)).toEqual([]);
    // Plain words alike count too: the mention may be the one deleted.
    expect(moveMentions(one, less, two)).toEqual([]);
    expect(moveMentions(one, less, [two[1]])).toEqual([]);
    // A letter like the name's last one, typed after it, is no such case,
    // nor is an edit elsewhere.
    expect(moveMentions('@Same now', '@Samee now', [two[0]])).toEqual([two[0]]);
    expect(moveMentions('@Same @Same now', '@Same @Same', two)).toEqual(two);
  });
});

it('finds the caret after typing, deleting and pasting', () => {
  expect(caretAfterEdit('ab', 'aXYb')).toBe(3);
  expect(caretAfterEdit('aXYb', 'ab')).toBe(1);
  expect(caretAfterEdit('', '@')).toBe(1);
  // A letter typed after its like.
  expect(caretAfterEdit('@se', '@see')).toBe(4);
  expect(caretAfterEdit('@see', '@se')).toBe(3);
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
  const { text: sent, mentions } = trimMentioned(text, [
    { ...seeds, start: 8 },
  ]);
  expect(sent).toBe(TEXT);
  expect(mentions).toEqual([seeds]);
  expect(splitMentions(TEXT, mentions)).toEqual(['Check ', seeds, ' now']);
  // A name that ends in white space is not cut.
  const spaced = { id: 'a1', name: 'Seed ', start: 6 };
  expect(trimMentioned('Check @Seed  ', [spaced])).toEqual({
    text: 'Check @Seed ',
    mentions: [spaced],
  });
});
