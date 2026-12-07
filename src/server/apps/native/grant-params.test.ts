import { describe, expect, it } from 'vitest';
import { nativeGrantParamsFromRecord } from './grant-params';

describe('nativeGrantParamsFromRecord', () => {
  it('keeps a param named __proto__ as a param, for the domain to refuse', () => {
    const body = JSON.parse('{"params":{"__proto__":["steps"]}}');
    expect(Object.entries(nativeGrantParamsFromRecord(body.params))).toEqual([
      ['__proto__', ['steps']],
    ]);
  });

  it('refuses a record whose prototype a deserializer replaced', () => {
    const params = {};
    Object.setPrototypeOf(params, ['steps']);
    expect(() => nativeGrantParamsFromRecord(params)).toThrow(/plain object/);
  });
});
