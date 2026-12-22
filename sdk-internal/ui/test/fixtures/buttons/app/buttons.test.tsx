import { expect, open, test } from 'nsh/test';
import type { Platform } from 'nsh/test';

const LONG =
  'Download the soil report of every bed in the garden and send it to all the members';

const LOOKS: [Platform, Record<string, unknown>][] = [
  ['ios', {}],
  ['android', {}],
  ['web', {}],
  ['web', { platform: 'macos' }],
  ['web', { platform: 'windows' }],
];

test('ends a label too long for its button inside it, on every look', async () => {
  for (const [platform, params] of LOOKS) {
    const app = await open('./main.tsx', {
      platform,
      width: 390,
      height: 800,
      host: { params, handlers: {} },
    });
    await app.waitFor('label:Save');
    for (const label of [LONG, `Add: ${LONG}`, `Full: ${LONG}`]) {
      const button = app.layout(`label:${label}`)!;
      const text = app.layout(`text:${label}`)!;
      expect(button.width).toBeLessThanOrEqual(390);
      expect(text.x).toBeGreaterThan(button.x);
      expect(text.x + text.width).toBeLessThan(button.x + button.width);
      // One line, whatever its length.
      expect(text.height).toBeLessThan(30);
    }
    // A label that fits keeps its own width.
    const short = app.layout('text:Add bed')!;
    expect(short.width).toBeGreaterThan(40);
    expect(app.layout('label:Add bed')!.width).toBeLessThan(160);
  }
});
