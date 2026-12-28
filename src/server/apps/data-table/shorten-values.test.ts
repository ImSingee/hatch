import { expect, it } from 'vitest';
import { shortenValues } from './shorten-values';

it('cuts what is longer, and names every value that is not whole', () => {
  const json = { list: 'x'.repeat(40) };
  expect(
    shortenValues(
      {
        id: 'an-id-longer-than-the-limit',
        fits: 'x'.repeat(16),
        text: 'y'.repeat(17),
        // The limit falls into the middle of the smile.
        smile: `${'z'.repeat(15)}😀`,
        json,
        small: [1],
        count: 12_345_678_901_234,
        none: null,
      },
      16,
    ),
  ).toEqual({
    row: {
      id: 'an-id-longer-than-the-limit',
      fits: 'x'.repeat(16),
      text: 'y'.repeat(16),
      smile: 'z'.repeat(15),
      json: JSON.stringify(json).slice(0, 16),
      small: [1],
      count: 12_345_678_901_234,
      none: null,
    },
    shortened: [
      { id: 'an-id-longer-than-the-limit', field: 'text', length: 17 },
      { id: 'an-id-longer-than-the-limit', field: 'smile', length: 17 },
      {
        id: 'an-id-longer-than-the-limit',
        field: 'json',
        length: JSON.stringify(json).length,
      },
    ],
  });
});
