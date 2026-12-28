/** What a task's form sends: nothing the user wrote gets lost, and the
 * task's own defaults count where they left a field alone. */
import { describe, expect, it } from 'vitest';
import {
  choicesOf,
  firstValues,
  rawInput,
  runFields,
  runInput,
} from '../app/core/run-form';
import type { JsonSchema } from '../app/core/run-form';

const SCHEMA: JsonSchema = {
  type: 'object',
  required: ['bed', 'dry', 'plan'],
  'x-hatch-order': ['bed', 'litres', 'level', 'dry', 'quiet', 'note', 'plan'],
  properties: {
    plan: { type: 'array' },
    note: { anyOf: [{ type: 'null' }, { type: 'string', title: 'Note' }] },
    quiet: { type: 'boolean' },
    dry: { type: 'boolean' },
    level: { type: 'integer', enum: [1, 2], 'x-hatch-enum-titles': ['Low'] },
    litres: { type: ['number', 'null'], default: 4 },
    bed: { type: 'string' },
  },
};
const fields = runFields(SCHEMA)!;
const first = firstValues(fields);
const send = (values: Record<string, unknown>) =>
  runInput(fields, { ...first, ...values }, new Set(Object.keys(values)));

describe('the form of a task', () => {
  it('has a field for each property, in the order the task gives', () => {
    expect(
      fields.map(({ key, label, kind, required }) => [
        key,
        label,
        kind,
        required,
      ]),
    ).toEqual([
      ['bed', 'bed', 'string', true],
      ['litres', 'litres', 'number', false],
      ['level', 'level', 'enum', false],
      ['dry', 'dry', 'boolean', true],
      ['quiet', 'quiet', 'boolean', false],
      ['note', 'Note', 'string', false],
      ['plan', 'plan', 'json', true],
    ]);
    expect(choicesOf(fields[2])).toEqual([
      { value: '1', label: 'Low' },
      { value: '2', label: '2' },
    ]);
  });

  it('leaves out what was not touched, and sends a text that was emptied', () => {
    expect(send({ plan: '[]' })).toEqual({
      input: { bed: '', litres: 4, dry: false, plan: [] },
    });
    expect(
      send({ plan: '[1]', note: '', litres: '', level: '2', quiet: false }),
    ).toEqual({
      input: {
        bed: '',
        level: 2,
        dry: false,
        quiet: false,
        note: '',
        plan: [1],
      },
    });
  });

  it('says which JSON is missing or broken instead of leaving it out', () => {
    expect(send({})).toEqual({ error: { kind: 'required', field: 'plan' } });
    expect(send({ plan: '[' })).toEqual({
      error: { kind: 'invalidJson', field: 'plan' },
    });
  });

  it('takes the whole input as JSON where no form fits', () => {
    expect(runFields(null)).toBeNull();
    expect(runFields({ type: 'array' })).toBeNull();
    expect(rawInput('  ')).toEqual({ input: {} });
    expect(rawInput('{"bed":"A"}')).toEqual({ input: { bed: 'A' } });
    expect(rawInput('{')).toEqual({ error: { kind: 'invalidJson' } });
    expect(rawInput('[1]')).toEqual({ error: { kind: 'noObject' } });
  });
});
