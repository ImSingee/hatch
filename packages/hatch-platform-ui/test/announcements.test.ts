/**
 * Announcements of the central server (`docs/central-server-protocol.md`):
 * the vectors every host's tests read, and what the UI does with them.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { announcementText, isWebLink } from '../app/core/announcements';
import { readAnnouncementsChanged } from '../app/host/contract';
import {
  VECTORS,
  VECTORS_PATH,
  written,
} from '../scripts/announcement-vectors';

describe('announcements', () => {
  it('keeps the vectors as the script writes them', () => {
    // The hosts read the file, so it must be what the script says.
    expect(fs.readFileSync(VECTORS_PATH, 'utf8')).toBe(written());
    const refused = VECTORS.cases.flatMap((one) =>
      'refused' in one ? [one.refused] : [],
    );
    for (const reason of [
      'too_large',
      'malformed',
      'unknown_key',
      'bad_signature',
      'invalid',
      'wrong_client',
      'from_future',
      'expired',
      'older',
    ])
      expect(refused).toContain(reason);
  });

  it('signs the bytes the protocol names', () => {
    const [vector] = VECTORS.cases;
    const { payload, signatures } = JSON.parse(vector!.body);
    const [key] = VECTORS.keys;
    const raw = Buffer.from(key!.public_key, 'base64');
    expect(createHash('sha256').update(raw).digest('hex').slice(0, 16)).toBe(
      key!.id,
    );
    expect(signatures[0].key).toBe(key!.id);
    const publicKey = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') },
      format: 'jwk',
    });
    const signed = Buffer.concat([
      Buffer.from('hatch.announcements.v1\n'),
      Buffer.from(payload, 'base64'),
    ]);
    expect(
      verify(null, signed, publicKey, Buffer.from(signatures[0].sig, 'base64')),
    ).toBe(true);
  });

  it('takes every entry a host may send as it is', () => {
    const sent = VECTORS.cases.flatMap((one) =>
      'accepted' in one ? [{ announcements: one.accepted.shown }] : [],
    );
    expect(sent.length).toBeGreaterThan(20);
    expect(sent.map(readAnnouncementsChanged)).toEqual(sent);
  });

  it('opens web pages only', () => {
    const { links } = VECTORS;
    expect(links.map(({ url }) => ({ url, opens: isWebLink(url) }))).toEqual(
      links,
    );
  });

  it('speaks the first language it has, or the nearest there is', () => {
    const text = { en: 'Hello', 'zh-CN': '你好', pt: 'Olá', 'pt-BR': 'Oi' };
    const says = (...languages: string[]) => announcementText(text, languages);
    expect(says('zh-CN')).toBe('你好');
    expect(says('zh_cn')).toBe('你好');
    expect(says('zh-TW')).toBe('你好');
    expect(says('pt-PT')).toBe('Olá');
    expect(says('pt-BR')).toBe('Oi');
    expect(says('fr')).toBe('Hello');
    expect(says()).toBe('Hello');
    // The list decides, as it does for the UI's own words.
    expect(says('fr-FR', 'zh-CN', 'en-US')).toBe('你好');
    expect(says('fr-FR', 'en-US', 'zh-CN')).toBe('Hello');
    // Another script only once no language of the list is there.
    expect(says('zh-TW', 'en-US')).toBe('Hello');
  });

  it('tells the Chinese scripts apart, however the system writes them', () => {
    const regions: Record<string, string>[] = [
      { en: 'Hello', 'zh-CN': '简', 'zh-TW': '繁' },
      { 'zh-TW': '繁', 'zh-CN': '简', en: 'Hello' },
      { 'zh-Hant': '繁', en: 'Hello', 'zh-Hans': '简' },
      { zh: '简', 'zh-HK': '繁', en: 'Hello' },
    ];
    const read = (tags: string[]) =>
      regions.map((text) => tags.map((tag) => announcementText(text, [tag])));
    const hant = [
      'zh-Hant-TW',
      'zh-TW-u-nu-latn',
      'zh-Hant-HK',
      'zh-HK',
      'zh-MO',
      'zh-Hant',
    ];
    const hans = ['zh-Hans-CN', 'zh-CN', 'zh-Hans-HK', 'zh-SG', 'zh'];
    expect(read(hant)).toEqual(regions.map(() => hant.map(() => '繁')));
    expect(read(hans)).toEqual(regions.map(() => hans.map(() => '简')));
  });

  it('takes the region, else the text for all of them, else English', () => {
    const text = { de: 'Hallo', 'zh-CN': '中', 'zh-Hans': '简', en: 'Hello' };
    expect(announcementText(text, ['zh-Hans-CN'])).toBe('中');
    expect(announcementText(text, ['zh-SG'])).toBe('简');
    expect(announcementText({ ...text, 'zh-SG': '新' }, ['zh-Hans-SG'])).toBe(
      '新',
    );
    expect(announcementText(text, ['fr'])).toBe('Hello');
  });

  it('does not depend on the order of the keys', () => {
    const one = { 'pt-PT': 'Olá', 'pt-BR': 'Oi', en: 'Hello' };
    const other = { en: 'Hello', 'pt-BR': 'Oi', 'pt-PT': 'Olá' };
    expect(announcementText(one, ['pt-AO'])).toBe(
      announcementText(other, ['pt-AO']),
    );
  });
});
