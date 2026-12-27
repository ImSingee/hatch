import { expect, it } from 'vitest';
import { keepSameRows } from '../app/core/same-rows';

it('keeps the rows that hold what they held, and no other', () => {
  const rows = () => [
    { key: 'a', text: 'One', files: [{ id: 'f1' }], note: null },
    { key: 'b', text: 'Two', files: [], note: null },
    { key: 'c', text: 'Three', files: [], note: null },
  ];
  const before = rows();
  const after = rows();
  after[1].text = 'Two, and more';
  after[2].files = [{ id: 'f2' }];
  const next = keepSameRows(before, [{ ...after[0], key: 'new' }, ...after]);
  expect(next.map((row) => before.indexOf(row))).toEqual([-1, 0, -1, -1]);
  expect(next[2]).toBe(after[1]);
});
