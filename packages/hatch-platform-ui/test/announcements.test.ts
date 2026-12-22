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

  it("speaks the UI's language, or the nearest there is", () => {
    const text = { en: 'Hello', 'zh-CN': '你好', pt: 'Olá', 'pt-BR': 'Oi' };
    expect(announcementText(text, 'zh-CN')).toBe('你好');
    expect(announcementText(text, 'zh_cn')).toBe('你好');
    expect(announcementText(text, 'zh-TW')).toBe('你好');
    expect(announcementText(text, 'pt-PT')).toBe('Olá');
    expect(announcementText(text, 'pt-BR')).toBe('Oi');
    expect(announcementText(text, 'fr')).toBe('Hello');
  });
});
