/** The instance's web pages inside the app: `page-vectors.json` holds what
 * each address is, which every native host reads too. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isPagePath, pagePath, pagePlace } from '../app/core/pages';

const vectors = JSON.parse(
  readFileSync(new URL('../page-vectors.json', import.meta.url), 'utf8'),
) as {
  origin: string;
  addresses: { address: string; place: string }[];
  paths: { path: string; opens: boolean }[];
};

describe('pages of the instance', () => {
  it('places every address in page-vectors.json as the hosts must', () => {
    expect(vectors.addresses.length).toBeGreaterThan(100);
    for (const { address, place } of vectors.addresses)
      expect({ address, place: pagePlace(address, vectors.origin) }).toEqual({
        address,
        place,
      });
  });

  it('opens only the first paths the hosts take', () => {
    for (const { path, opens } of vectors.paths)
      expect({ path, opens: isPagePath(path, vectors.origin) }).toEqual({
        path,
        opens,
      });
  });

  it('keeps the query and the fragment of an address it opens', () => {
    expect(
      pagePath(
        `${vectors.origin}/app/notes/tasks/runs?task=sync#r1`,
        vectors.origin,
      ),
    ).toBe('/app/notes/tasks/runs?task=sync#r1');
    expect(pagePath(`${vectors.origin}/app/notes`, vectors.origin)).toBeNull();
    expect(
      pagePath('https://evil.example/settings', vectors.origin),
    ).toBeNull();
  });
});
