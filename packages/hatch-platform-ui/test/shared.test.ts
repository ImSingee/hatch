/**
 * The notification modules the platform UI copies from
 * `packages/hatch-platform-api` match their sources, so the stream, the
 * versions and the answers read as on the Web and the phone.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sharedFiles } from '../scripts/shared';

describe('the shared notification modules', () => {
  it('match packages/hatch-platform-api (pnpm platform-ui:generate)', () => {
    const stale = sharedFiles()
      .filter(
        (file) =>
          !fs.existsSync(file.path) ||
          fs.readFileSync(file.path, 'utf8') !== file.content,
      )
      .map((file) => file.path);
    expect(stale).toEqual([]);
  });
});
