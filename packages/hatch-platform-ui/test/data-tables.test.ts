import { expect, test } from 'vitest';
import { parseRow } from '../app/core/data-tables';

const field = (name: string, kind: string) => ({
  name,
  kind,
  optional: true,
  filled: false,
  choices: null,
});
const FIELDS = [field('size', 'number'), field('meta', 'json')];

test('refuses a number JSON has no text for, which would be sent as null', () => {
  const problem = (text: string) => parseRow(text, FIELDS, true);
  expect(problem('{"size": 1e400}')).toEqual({
    problem: { kind: 'type', field: 'size', type: 'number' },
  });
  expect(problem('{"meta": {"at": [1, -1e400]}}')).toEqual({
    problem: { kind: 'type', field: 'meta', type: 'json' },
  });
  expect(problem('{"size": 1e30, "meta": {"at": [null, 1]}}')).toEqual({
    row: { size: 1e30, meta: { at: [null, 1] } },
  });
});
