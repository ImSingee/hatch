import { expect, open, test } from 'nsh/test';

const GAP = 16;
const ROW = 80;

/** Layout reports whole points: within two of what is wanted. */
const near = (difference: number) => Math.abs(difference) <= 2;

test('places tiles by column and row, and cuts one wider than the grid', async () => {
  const app = await open('./main.tsx', { width: 1000, height: 900 });
  await app.waitFor('label:North');
  const north = app.layout('label:North');
  const south = app.layout('label:South');
  const west = app.layout('label:West');
  if (!north || !south || !west) throw new Error('a tile is missing');
  const column = south.width;
  // Two columns and the gap between them; two rows and theirs.
  expect(near(north.width - (2 * column + GAP))).toBe(true);
  expect(near(north.height - ROW)).toBe(true);
  expect(near(south.height - (2 * ROW + GAP))).toBe(true);
  expect(near(south.x - (north.x + north.width + GAP))).toBe(true);
  expect(near(south.y - north.y)).toBe(true);
  // Six columns from the eleventh of twelve: moved back to fit.
  expect(near(west.width - (6 * column + 5 * GAP))).toBe(true);
  expect(near(west.y - (north.y + 2 * (ROW + GAP)))).toBe(true);

  await app.press('Four columns');
  await app.waitUntil(
    () => Math.abs((app.layout('label:South')?.width ?? 0) - column) > 1,
  );
  const grid = app.layout('label:West');
  const first = app.layout('label:North');
  if (!grid || !first) throw new Error('a tile is missing');
  // All four columns, from the first.
  expect(near(grid.x - first.x)).toBe(true);
  const narrow = app.layout('label:South')?.width ?? 0;
  expect(near(grid.width - (4 * narrow + 3 * GAP))).toBe(true);
});

test('shows the page and picks another, and shows no dots for one page', async () => {
  const app = await open('./main.tsx');
  await app.waitFor('text:On page 1');
  expect(app.accessibility('label:Page 1 of 3')?.selected).toBe(true);
  await app.press('label:Page 3 of 3');
  await app.waitFor('text:On page 3');
  expect(app.accessibility('label:Page 3 of 3')?.selected).toBe(true);
  expect(app.accessibility('label:Page 1 of 3')?.selected).toBe(false);
  await app.press('One page');
  await app.waitUntil(() => !app.shows('label:Page 1 of 1'));
  expect(app.shows('label:Page 2 of 3')).toBe(false);
});

test('keeps the page shown in view among more dots than fit', async () => {
  const app = await open('./main.tsx', { width: 320, height: 900 });
  await app.waitFor('text:On page 1');
  const first = app.layout('label:Page 1 of 3');
  if (!first) throw new Error('no dots');
  // Few dots: in the middle.
  expect(near(first.x + (3 * first.width + 2 * 4) / 2 - 160)).toBe(true);
  await app.press('Many pages');
  await app.waitFor('text:On page 20');
  await app.waitUntil(() => {
    const last = app.layout('label:Page 20 of 20');
    return Boolean(last && last.x >= 0 && last.x + last.width <= 320);
  });
  // The others scroll to.
  await app.press('label:Page 1 of 20');
  await app.waitFor('text:On page 1');
});

test('scrolls only the dots, not the page around them', async () => {
  // The dots sit below the fold of a short window.
  const app = await open('./main.tsx', { width: 320, height: 400 });
  await app.waitFor('label:Page 1 of 3');
  const top = app.layout('label:Four columns')?.y;
  if (top === undefined) throw new Error('no button');
  expect(top >= 0).toBe(true);
  await app.press('Many pages');
  await app.waitFor('text:On page 20');
  await app.waitUntil(() => {
    const last = app.layout('label:Page 20 of 20');
    return Boolean(last && last.x >= 0 && last.x + last.width <= 320);
  });
  expect(app.layout('label:Four columns')?.y).toBe(top);
});

test("keeps a card's content as its title changes", async () => {
  const app = await open('./main.tsx');
  await app.type('label:Note', 'Basil');
  await app.press('Rename');
  await app.waitFor('text:Kitchen herbs');
  // Made again, the field would be empty.
  expect(app.value('label:Note')).toBe('Basil');
});

for (const [width, rows] of [
  [1000, 1],
  [360, 2],
] as const)
  test(`lays five icon tiles in ${rows} row(s) ${width} points wide`, async () => {
    const app = await open('./main.tsx', { width, height: 1600 });
    await app.waitFor('label:Orchard');
    const first = app.layout('label:Seed swap');
    const last = app.layout('label:Orchard');
    if (!first || !last) throw new Error('a tile is missing');
    // Five tiles: one row when they fit; three to a row on a phone, so
    // the fourth starts the next.
    expect(near(last.y - first.y) === (rows === 1)).toBe(true);
    if (rows === 2) {
      const fourth = app.layout('label:Rain gauge');
      if (!fourth) throw new Error('a tile is missing');
      expect(near(fourth.x - first.x)).toBe(true);
    }
  });

for (const platform of ['ios', 'macos'] as const)
  test(`${platform}: an icon tile opens on a press and offers its menu`, async () => {
    const app = await open('./main.tsx', { platform, height: 1600 });
    await app.waitFor('label:Compost');
    await app.press('label:Compost');
    await app.waitFor('text:pressed:open:Compost');
    if (platform === 'ios') await app.longPress('label:Orchard');
    else await app.rightClick('label:Orchard');
    await app.press('label:Details of Orchard');
    await app.waitFor('text:pressed:details:Orchard');
  });
