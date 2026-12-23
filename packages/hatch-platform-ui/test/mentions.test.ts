/**
 * A message's mentions as the instance keeps them: the parts the UI writes
 * are those the web composer writes, and stored ones read back.
 */
import { describe, expect, it } from 'vitest';
import {
  composerDisplayText,
  composerInputSchema,
} from '~agent/composer-content';
import { messageParts, readParts } from '../app/core/mentions';

const seeds = { id: 'app1', name: 'Seed Shelf', slug: 'seeds', start: 6 };

describe('mentions in a message', () => {
  it('go as parts the instance takes, and read back the same', () => {
    const message = { text: 'Check @Seed Shelf now', mentions: [seeds] };
    const parts = messageParts(message);
    expect(parts).toEqual([
      { type: 'text', text: 'Check ' },
      { type: 'app', id: 'app1', name: 'Seed Shelf', slug: 'seeds' },
      { type: 'text', text: ' now' },
    ]);
    expect(composerInputSchema.parse(parts)).toEqual(parts);
    expect(composerDisplayText(parts)).toBe(message.text);
    expect(readParts(parts)).toEqual({ ...message, complete: true });
  });

  it('stay whole at the end, also a name that ends in white space', () => {
    const spaced = { id: 'app1', name: 'Seed ', slug: 'seeds', start: 6 };
    const message = { text: 'Check @Seed ', mentions: [spaced] };
    expect(readParts(messageParts(message))).toEqual({
      ...message,
      complete: true,
    });
  });

  it('leave a message of files only without a part', () => {
    expect(messageParts({ text: '', mentions: [] })).toEqual([]);
  });

  it('show a part this UI does not know, which it cannot write back', () => {
    expect(
      readParts([
        { type: 'text', text: ' See ' },
        { type: 'page', id: 'x' },
      ]),
    ).toEqual({ text: 'See', mentions: [], complete: false });
  });
});
