import { expect, open, test } from 'nsh/test';

test('lays the calendar sheet across a phone held sideways, clear of its sides', async () => {
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 932,
    height: 430,
    safeArea: { left: 59, right: 59, bottom: 21 },
  });
  await app.press('label:Sow on');
  await app.waitFor('text:15');
  // April 2026: the 12th is a Sunday, the 18th a Saturday.
  const sunday = app.layout('text:12')!;
  const saturday = app.layout('text:18')!;
  expect(sunday.x).toBeGreaterThanOrEqual(59);
  expect(saturday.x + saturday.width).toBeLessThanOrEqual(932 - 59);
  // A sheet across the screen, not a popup's width at its left edge.
  expect(saturday.x).toBeGreaterThan(932 / 2);
});
