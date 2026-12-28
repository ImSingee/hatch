/** Which addresses the web player takes, by the fixtures every client runs. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  isLink,
  webhookAddress,
} from '../../../../sdk-internal/app/src/native-addresses';

const fixture = (file: string) =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../clients/phone-core/fixtures/${file}`,
        import.meta.url,
      ),
      'utf8',
    ),
  ) as Record<string, unknown>;

it('sends files to and fetches them from the App’s own webhook only', () => {
  const cases = fixture('media/addresses.json').addresses as {
    name: string;
    use: string | string[];
    value: string;
    expected: string;
    instance?: string;
    url?: string;
  }[];
  const uploads = cases.filter(({ use }) => [use].flat().includes('upload'));
  expect(uploads.length).toBeGreaterThan(40);
  for (const { name, value, expected, instance } of uploads)
    expect([
      name,
      webhookAddress(instance ?? 'https://hatch.example', 'podcasts', value) !==
        null,
    ]).toEqual([name, expected === 'token']);
});

it('opens web, mail and phone links only', () => {
  const { opens, refused } = fixture('device/links.json') as {
    opens: string[];
    refused: string[];
  };
  expect(opens.filter((url) => !isLink(url))).toEqual([]);
  expect(refused.filter(isLink)).toEqual([]);
  const long = (length: number) => `https://a.example/${'x'.repeat(length)}`;
  expect(isLink(long(8192 - 18))).toBe(true);
  expect(isLink(long(8193 - 18))).toBe(false);
});
