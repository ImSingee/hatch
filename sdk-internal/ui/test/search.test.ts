import { expect, test } from 'vitest';
import { searchGroups, searchHits } from '../src/navigation/search';
import type { SearchOption } from '../src/navigation/search';

const option = (
  id: string,
  label: string,
  more: Partial<SearchOption> = {},
): SearchOption => ({ src: null, ...more, id, label }) as SearchOption;

test('finds options by every word of the query, the named ones first', () => {
  const groups = [
    { label: 'Places', options: [option('desk', 'Desk')] },
    {
      label: 'Apps',
      options: [
        option('log', 'Harvest log', { detail: 'What the garden gave' }),
        option('beds', 'Garden beds'),
        option('swap', 'Seeds', { keywords: ['garden-swap'] }),
      ],
    },
  ];
  const ids = (query: string) =>
    searchGroups(groups, query).map(({ label, options }) => [
      label,
      ...options.map(({ id }) => id),
    ]);
  expect(ids('  ')).toEqual([
    ['Places', 'desk'],
    ['Apps', 'log', 'beds', 'swap'],
  ]);
  expect(ids('GARDEN')).toEqual([['Apps', 'beds', 'log', 'swap']]);
  // A group without a name that has them comes after one with.
  expect(
    searchGroups(
      [
        {
          label: 'Places',
          options: [option('me', 'Me', { detail: 'Your seeds' })],
        },
        ...groups,
      ],
      'seeds',
    ).map(({ label }) => label),
  ).toEqual(['Apps', 'Places']);
  expect(ids('log garden')).toEqual([['Apps', 'log']]);
  // Words are found in one text, never across two.
  expect(ids('logwhat')).toEqual([]);
});

test('marks what matches in the text as it is written', () => {
  expect(searchHits('Garden beds', 'BED gar')).toEqual([
    { text: 'Gar', hit: true },
    { text: 'den ', hit: false },
    { text: 'bed', hit: true },
    { text: 's', hit: false },
  ]);
  // Its lower case is longer than it.
  expect(searchHits('İzmir', 'zmir')).toEqual([
    { text: 'İ', hit: false },
    { text: 'zmir', hit: true },
  ]);
  expect(searchHits('Desk', '')).toEqual([{ text: 'Desk', hit: false }]);
});
