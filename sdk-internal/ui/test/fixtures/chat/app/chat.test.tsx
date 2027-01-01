import { markdownAsCopied } from '@hatch/ui/surfaces';
import { expect, open, test } from 'nsh/test';

// The marks are those NSH draws and copies: change them with NSH.
test('Markdown as copied has the marks of its lists', () => {
  expect(
    markdownAsCopied(
      [
        '9. one\n10. **two**\n    - in\n      - deep\n        - deeper',
        '- [x] done\n- [ ] open',
        '| a | b |\n| - | - |\n| 1 | 2 |',
        '> - quoted',
        '```ts\nlet a = 1;\n\nb();\n```',
      ].join('\n\n'),
    ),
  ).toBe(
    [
      '9. one\n10. two\n◦ in\n▪ deep\n▪ deeper',
      '✓ done\nopen',
      'a\tb\n1\t2',
      '• quoted',
      'let a = 1;\n\nb();',
    ].join('\n\n'),
  );
  // NSH's reader fails on it and gives its words.
  expect(markdownAsCopied('- > <!--\n1. a')).toBe('- > <!-- 1. a');
});

const log = (app: { texts(): string[] }) =>
  app.texts().find((text) => text.startsWith('log:')) ?? '';

for (const platform of ['macos', 'web'] as const) {
  test(`${platform}: Return sends and empties the field`, async () => {
    const app = await open('./main.tsx', { platform });
    await app.type('label:Message', 'Plan the beds');
    await app.submit('label:Message');
    expect(log(app)).toBe('log:plain:Plan the beds');
    expect(app.value('label:Message')).toBe('');
  });

  test(`${platform}: the Return that ends a composition does not send`, async () => {
    const app = await open('./main.tsx', { platform });
    await app.type('label:Message', 'Plan ');
    await app.compose('label:Message', 'nihao');
    await app.submit('label:Message');
    expect(log(app)).toBe('log:');
    await app.wait(300);
    await app.submit('label:Message');
    expect(log(app)).toBe('log:plain:Plan nihao');
  });
}

test('ios: Return starts a line; the send button sends', async () => {
  const app = await open('./main.tsx', { platform: 'ios' });
  await app.type('label:Message', 'Plan the beds');
  await app.submit('label:Message');
  expect(log(app)).toBe('log:');
  await app.press('label:Send >> nth=0');
  expect(log(app)).toBe('log:plain:Plan the beds');
});

test('ios: nothing sends while a composition is under way', async () => {
  const app = await open('./main.tsx', { platform: 'ios' });
  // The first composer's: each composer of the page has one.
  const send = 'label:Send >> nth=0';
  await app.type('label:Message', 'Plan ');
  expect(app.enabled(send)).toBe(true);
  await app.compose('label:Message', 'ni');
  expect(app.enabled(send)).toBe(false);
  await app.compose('label:Message', '');
  expect(app.enabled(send)).toBe(true);
});

test('ios: a composer without tools keeps its one row', async () => {
  const app = await open('./composers.tsx', { platform: 'ios' });
  const field = app.layout('label:Without tools')!;
  const send = app.layout('label:Send without tools')!;
  expect(send.y).toBeLessThan(field.y + field.height);
});

test("a handler of the App's own gets the text alone without mentions", async () => {
  const app = await open('./composers.tsx', { platform: 'macos' });
  await app.type('label:Own handler', 'Plan');
  await app.submit('label:Own handler');
  expect(log(app)).toBe('log:Plan|false');
});

test('an empty message does not send', async () => {
  const app = await open('./main.tsx', { platform: 'macos' });
  await app.type('label:Message', '   ');
  await app.submit('label:Message');
  expect(log(app)).toBe('log:');
});

test('a running Agent is stopped, or takes a queued message', async () => {
  const app = await open('./main.tsx', { platform: 'macos' });
  await app.type('label:Running message', 'Wait');
  await app.submit('label:Running message');
  expect(log(app)).toBe('log:');
  // The running composer's; the queued one has a stop button too.
  await app.press('label:Stop >> nth=0');
  expect(log(app)).toBe('log:running:stop');
  await app.type('label:Queued message', 'Next');
  await app.submit('label:Queued message');
  expect(log(app)).toBe('log:running:stop|queued:Next');
});

test('an uploading attachment holds the message until removed', async () => {
  const app = await open('./main.tsx', { platform: 'macos' });
  await app.type('label:Upload message', 'With a file');
  await app.submit('label:Upload message');
  expect(log(app)).toBe('log:');
  await app.press('label:Remove plan.pdf');
  await app.submit('label:Upload message');
  expect(log(app)).toBe('log:upload:With a file');
});

const HELD =
  'text:An attachment is still uploading. Send again once it is ready.';

for (const [by, platform] of [
  ['Return', 'macos'],
  ['the send button', 'ios'],
] as const) {
  test(`${by} during an upload says so until it is ready, then sends only when asked again`, async () => {
    const app = await open('./main.tsx', { platform });
    // The uploading composer's Send comes after Message's and Queued's.
    const send = () =>
      by === 'Return'
        ? app.submit('label:Upload message')
        : app.press('label:Send >> nth=2');
    await app.type('label:Upload message', 'With a file');
    expect(app.shows(HELD)).toBe(false);
    await send();
    expect(app.shows(HELD)).toBe(true);
    expect(log(app)).toBe('log:');
    await app.press('label:Finish upload');
    await app.wait(50);
    expect(app.shows(HELD)).toBe(false);
    expect(log(app)).toBe('log:');
    expect(app.value('label:Upload message')).toBe('With a file');
    await send();
    expect(log(app)).toBe('log:upload:With a file');
  });
}

test('the word that an attachment uploads goes when it is removed', async () => {
  const app = await open('./main.tsx', { platform: 'macos' });
  // The attachment alone is a message too.
  await app.submit('label:Upload message');
  expect(app.shows(HELD)).toBe(true);
  await app.press('label:Remove plan.pdf');
  await app.wait(50);
  expect(app.shows(HELD)).toBe(false);
});

test('a send the App refuses keeps the draft', async () => {
  const app = await open('./main.tsx', { platform: 'macos' });
  await app.type('label:Kept message', 'Try again');
  await app.submit('label:Kept message');
  expect(log(app)).toBe('log:kept:Try again');
  expect(app.value('label:Kept message')).toBe('Try again');
});

test('a slow send takes only the sent text out of the field', async () => {
  const app = await open('./main.tsx', { platform: 'macos' });
  await app.type('label:Slow message', 'First');
  await app.submit('label:Slow message');
  await app.type('label:Slow message', ' second');
  await app.press('label:Deliver');
  await app.wait(50);
  expect(log(app)).toBe('log:slow:First');
  expect(app.value('label:Slow message')).toBe('second');
});

test('android: the send button ends a composition, then sends', async () => {
  const app = await open('./main.tsx', { platform: 'android' });
  const send = 'label:Send >> nth=0';
  await app.type('label:Message', 'Plan ');
  await app.compose('label:Message', 'ok');
  expect(app.enabled(send)).toBe(true);
  // The press reaches the button while the field still composes: the
  // button takes the focus off the field to end the composition and waits
  // for the end. Headless, that blur reports no end (the wait for one is
  // unit-tested), so this drives the other way out: after a second the
  // button sends what the field holds.
  await app.press(send);
  await app.wait(50);
  expect(log(app)).toBe('log:');
  await app.wait(1000);
  // A headless composition is not in the value; on Android the composed
  // word is.
  expect(log(app)).toBe('log:plain:Plan');
  expect(app.value('label:Message')).toBe('');
});

for (const [shell, enabled] of [
  ['android', true],
  ['ios', false],
] as const) {
  test(`the web player follows the platform its shell names: ${shell}`, async () => {
    // The Mobile app's WebView runs the web player and names its platform
    // (`?platform=`): on Android the send button ends a composition, on iOS
    // it waits. (A touch browser that names none waits too: unit-tested,
    // as headless web is a desktop.)
    const app = await open('./main.tsx', {
      platform: 'web',
      // A host that handles a call is one the app sees (`host.available()`).
      host: {
        params: { platform: shell },
        handlers: { 'hatch.native.supports': false },
      },
    });
    await app.type('label:Message', 'Plan ');
    await app.compose('label:Message', 'ni');
    expect(app.enabled('label:Send >> nth=0')).toBe(enabled);
  });
}

test('the web player follows an Android device its browser runs on', async () => {
  // A browser names no platform and keeps the web look; on an Android
  // device the web player says so (`deviceOS`), and the send button ends a
  // composition as Android's keyboards need.
  const app = await open('./main.tsx', {
    platform: 'web',
    host: {
      params: { deviceOS: 'android' },
      handlers: { 'hatch.native.supports': false },
    },
  });
  await app.type('label:Message', 'Plan ');
  await app.compose('label:Message', 'ok');
  expect(app.enabled('label:Send >> nth=0')).toBe(true);
});

test('android: a composer that goes away while its send waits never sends', async () => {
  const app = await open('./main.tsx', { platform: 'android' });
  await app.type('label:Leaving message', 'Plan ');
  await app.compose('label:Leaving message', 'ok');
  // The sixth Send is the leaving composer's (Running and Locked have none).
  await app.press('label:Send >> nth=5');
  await app.press('label:Leave');
  await app.wait(1100);
  expect(log(app)).toBe('log:');
});

test('a disabled composer neither stops nor removes attachments', async () => {
  const app = await open('./main.tsx');
  // The third Stop is the locked composer's (after Running and Queued).
  expect(app.enabled('label:Stop >> nth=2')).toBe(false);
  expect(app.enabled('label:Remove map.png')).toBe(false);
});

test('a failed attachment comes into view and says all of why', async () => {
  const app = await open('./strip.tsx', { width: 360, height: 700 });
  const shown = (name: string) => {
    const chip = app.layout(`text:${name}`);
    return Boolean(chip && chip.x >= 0 && chip.x + chip.width <= 360);
  };
  await app.waitFor('text:file-0.txt');
  expect(shown('file-5.txt')).toBe(false);
  await app.press('Fail the last');
  await app.waitUntil(() => shown('file-5.txt'));
  const name = app.layout('text:file-5.txt');
  const reason = app.layout(
    'text:Copy this file from the network to your computer first',
  );
  if (!name || !reason) throw new Error('no chip');
  // On more lines than one, inside the window.
  expect(reason.height).toBeGreaterThan(name.height * 1.5);
  expect(reason.x + reason.width).toBeLessThanOrEqual(360);
  await app.press('Fail the first');
  await app.waitUntil(() => shown('file-0.txt'));
});

test('ios: a swipe reveals the row actions, a press runs one', async () => {
  const app = await open('./rows.tsx', { platform: 'ios' });
  await app.drag('label:Row 1, A row', { x: -200 });
  await app.wait(500);
  await app.press('label:Archive');
  expect(log(app)).toBe('log:archive:Row 1');
});

test('ios: a press on a swiped row closes it, a second opens it', async () => {
  const app = await open('./rows.tsx', { platform: 'ios' });
  await app.drag('label:Row 1, A row', { x: -200 });
  await app.wait(500);
  await app.press('label:Row 1, A row');
  expect(log(app)).toBe('log:');
  await app.wait(500);
  await app.press('label:Row 1, A row');
  expect(log(app)).toBe('log:open:Row 1');
});

test('ios: the swipe actions follow the row as the App changes it', async () => {
  const app = await open('./rows.tsx', { platform: 'ios' });
  await app.drag('label:Row 1, A row', { x: -200 });
  await app.wait(500);
  await app.press('label:Archive all');
  await app.wait(300);
  await app.drag('label:Row 1, A row', { x: -200 });
  await app.wait(500);
  expect(app.shows('label:Archive')).toBe(false);
  await app.press('label:Restore');
  expect(log(app)).toBe('log:restore:Row 1');
});

test('ios: an open row closes when its actions change in number', async () => {
  const app = await open('./rows.tsx', { platform: 'ios' });
  await app.drag('label:Row 1, A row', { x: -200 });
  await app.wait(500);
  expect(app.shows('label:Archive')).toBe(true);
  await app.press('label:Allow pins');
  await app.wait(800);
  expect(app.shows('label:Archive')).toBe(false);
  await app.drag('label:Row 1, A row', { x: -300 });
  await app.wait(500);
  await app.press('label:Pin');
  expect(log(app)).toBe('log:pin:Row 1');
});

test('ios: an open row closes when an action goes away', async () => {
  const app = await open('./rows.tsx', { platform: 'ios' });
  await app.drag('label:Row 1, A row', { x: -200 });
  await app.wait(500);
  await app.press('label:Forbid deletes');
  await app.wait(800);
  expect(app.shows('label:Archive')).toBe(false);
  await app.drag('label:Row 1, A row', { x: -200 });
  await app.wait(500);
  expect(app.shows('label:Archive')).toBe(true);
  expect(app.shows('label:Delete')).toBe(false);
});

test('ios: a closed row leaves a drag toward the end alone', async () => {
  const app = await open('./rows.tsx', { platform: 'ios' });
  await app.dragAndHold('label:Row 1, A row', { x: 200 });
  expect(app.shows('label:Archive')).toBe(false);
  await app.drop();
});

test('ios: a disabled row runs none of its swipe actions', async () => {
  const app = await open('./rows.tsx', { platform: 'ios' });
  await app.drag('label:Row 1, A row', { x: -200 });
  await app.wait(500);
  expect(app.enabled('label:Archive')).toBe(true);
  await app.press('label:Lock rows');
  expect(app.enabled('label:Archive')).toBe(false);
  expect(app.enabled('label:Delete')).toBe(false);
});

test('ios: a vertical drag scrolls instead of swiping', async () => {
  const app = await open('./rows.tsx', { platform: 'ios' });
  await app.drag('label:Row 1, A row', { y: -200 });
  await app.wait(500);
  expect(app.shows('label:Archive')).toBe(false);
});

for (const platform of ['macos', 'web', 'ios'] as const) {
  test(`${platform}: the context menu runs the row actions`, async () => {
    const app = await open('./rows.tsx', { platform });
    if (platform === 'ios') await app.longPress('label:Row 3, A row');
    else await app.rightClick('label:Row 3, A row');
    await app.press('label:Delete');
    expect(log(app)).toBe('log:delete:Row 3');
  });
}

test('the status is read with the row', async () => {
  const app = await open('./rows.tsx', { platform: 'macos' });
  expect(app.shows('label:Row 0, Running, A row')).toBe(true);
});

test('loads pages until the rows fill the screen, then as it scrolls', async () => {
  const app = await open('./rows.tsx', { platform: 'ios' });
  const loaded = () =>
    Number(
      /loaded:(\d+)/.exec(
        app.texts().find((text) => text.startsWith('loaded:')) ?? '',
      )?.[1] ?? 0,
    );
  await app.waitUntil(() => loaded() > 6);
  await app.wait(300);
  const filled = loaded();
  expect(filled).toBeLessThan(60);
  await app.scroll('text:Row 1', 4000);
  await app.waitUntil(() => loaded() > filled);
});

for (const platform of ['ios', 'android', 'macos', 'web'] as const) {
  test(`${platform}: a page that does not scroll fills the pane above the composer`, async () => {
    const app = await open('./fill.tsx', { platform });
    const thread = app.layout('label:Messages');
    const composer = app.layout('label:Message');
    expect(thread).not.toBeNull();
    expect(composer).not.toBeNull();
    if (!thread || !composer) return;
    expect(thread.height).toBeGreaterThan(300);
    expect(composer.y).toBeGreaterThan(thread.y + thread.height - 1);
    expect(app.shows('text:Message 39')).toBe(true);
    // The first message is out of view: the lists of Android and the web
    // drop the rows far above the pane, the others lay it out there, clipped.
    const first = app.layout('text:Message 0');
    if (platform === 'android' || platform === 'web') {
      expect(first).toBeNull();
    } else {
      expect(first).not.toBeNull();
      if (first) expect(first.y + first.height).toBeLessThan(thread.y + 1);
    }
    // On iOS and Android the tab bar stays clear of the composer.
    const bar = app.layout('label:Sections');
    if (bar && (platform === 'ios' || platform === 'android'))
      expect(composer.y + composer.height).toBeLessThan(bar.y + 1);
  });
}

test('android: a page that does not scroll leaves the safe area to the bar below it', async () => {
  const app = await open('./fill.tsx', {
    platform: 'android',
    safeArea: { bottom: 24 },
  });
  const composer = app.layout('label:Message');
  const bar = app.layout('label:Sections');
  expect(composer).not.toBeNull();
  expect(bar).not.toBeNull();
  if (!composer || !bar) return;
  // The navigation bar holds the safe area under it: the page above it
  // does not keep that space again.
  expect(bar.y - (composer.y + composer.height)).toBeLessThan(24);
});

for (const entry of ['./first.tsx', './first-page.tsx']) {
  test(`${entry}: an empty paged list loads its first page`, async () => {
    const app = await open(entry, { platform: 'ios' });
    await app.waitFor('text:Bed 0');
    expect(app.shows('text:Bed 5')).toBe(true);
  });
}

test('an ask card keeps the draft the App holds when it is made again', async () => {
  const app = await open('./ask.tsx');
  await app.press('label:South bed');
  await app.press('label:Other');
  await app.type('label:Your answer', 'Patio pots');
  await app.press('label:Hide card');
  await app.press('label:Show card');
  expect(app.accessibility('label:South bed')?.checked).toBe('true');
  expect(app.accessibility('label:North bed')?.checked).toBe('false');
  expect(app.value('label:Your answer')).toBe('Patio pots');
});

test('a load asked for while a page loads runs when it ends', async () => {
  const app = await open('./late.tsx', { platform: 'ios' });
  await app.waitUntil(() => app.texts().includes('loaded:20'));
});

test('ios: a back label keeps its width unless it would reach the title', async () => {
  const app = await open('./back.tsx', { platform: 'ios' });
  await app.press('label:Open note');
  await app.wait(600);
  // "Settings" in full, as before pages could be filled: the button is
  // as wide as its label needs, past the title area's start (96).
  const back = app.layout('label:Back');
  expect(back && back.width).toBeGreaterThan(100);
  // A long title after a long one: its back label is long too.
  await app.press('label:Open long');
  await app.wait(600);
  await app.press('label:Open long');
  await app.wait(600);
  const longBack = app.layout('label:Back');
  const title = app.layout('role:header[Write the allotment newsletter]');
  expect(longBack && title).toBeTruthy();
  if (!longBack || !title) return;
  expect(longBack.x + longBack.width).toBeLessThanOrEqual(title.x);
});

for (const platform of ['macos', 'web'] as const) {
  test(`${platform}: a page that does not scroll and hides its title has no bar`, async () => {
    const app = await open('./bare.tsx', { platform });
    expect(app.layout('text:Top line')?.y).toBe(0);
  });
}

for (const platform of ['ios', 'macos'] as const) {
  test(`${platform}: a thread names the messages on screen and scrolls to one asked for`, async () => {
    const app = await open('./thread.tsx', { platform });
    const viewable = () =>
      (app.texts().find((text) => text.startsWith('viewable:')) ?? '')
        .slice('viewable:'.length)
        .split(',')
        .filter(Boolean);
    // It opens at the newest, which is on screen; the oldest is not.
    await app.waitUntil(() => viewable().includes('m39'));
    expect(viewable()).not.toContain('m0');
    const shown = viewable();
    expect(shown).toEqual(
      [...shown].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))),
    );
    await app.press('label:Go to the first');
    await app.waitUntil(() => viewable().includes('m0'));
    expect(app.shows('text:Message 0')).toBe(true);
    expect(viewable()).not.toContain('m39');
  });
}

test('a reply or a question the Markdown reader cannot show keeps its words', async () => {
  const app = await open('./unreadable.tsx', { platform: 'ios' });
  const source = '- > <!-- old 1. Update now';
  // The reader fails on it and gives its words: the reply, still streaming, and the question.
  expect(app.texts().filter((text) => text.startsWith(source))).toHaveLength(2);
  await app.press('label:Show deep');
  expect(app.texts().some((text) => text.includes('> deep'))).toBe(true);
  // A text that turns out unreadable as it streams in shows its words soon.
  await app.press('label:Show definition');
  await app.waitUntil(
    () => app.texts().filter((text) => text.startsWith(source)).length === 1,
  );
  await app.press('label:Show fails');
  await app.waitUntil(
    () => app.texts().filter((text) => text.startsWith(source)).length === 2,
  );
  // What is not finished may be blank for now: the start of a code block.
  await app.press('label:Show fence');
  await app.waitUntil(() => !app.shows('text:```'));
  await app.press('label:Finish');
  await app.press('label:Show comment');
  expect(app.shows('text:<!-- only a note -->')).toBe(true);
  await app.press('label:Show definition');
  expect(app.shows('text:[a]: https://example.com')).toBe(true);
  // A picture is something to show, also as the summary of a closed part.
  await app.press('label:Show picture');
  expect(app.texts().some((text) => text.includes('<details>'))).toBe(false);
});

test('Markdown nested past reading shows as it is written', async () => {
  const app = await open('./deep.tsx', { platform: 'ios' });
  const texts = app.texts();
  const shown = (text: string) => texts.some((line) => line.trim() === text);
  for (const word of ['reply', 'question', 'card'])
    expect(shown(`${'- '.repeat(150)}${word}`)).toBe(true);
  expect(shown('read')).toBe(true);
});

for (const platform of ['web', 'macos', 'windows', 'ios', 'android'] as const)
  test(`${platform}: a long message shows in part until it is opened, in its place`, async () => {
    const app = await open('./fold.tsx', { platform });
    await app.waitFor('label:Show all');
    // Only the long one has the button.
    expect(app.shows('label:Show all >> nth=1')).toBe(false);
    const first = `text:${Array.from({ length: 30 }, (_, index) => `Line ${index}`).join('\n')}`;
    const top = app.layout(first)!.y;
    const room = () => app.layout('text:And the pots.')!.y - top;
    const folded = room();
    expect(folded).toBeLessThan(320);

    await app.press('label:Show all');
    await app.waitFor('label:Show less');
    expect(app.layout(first)!.y).toBe(top);
    await app.press('label:Show less');
    await app.waitFor('label:Show all');
    expect(app.layout(first)!.y).toBe(top);
    expect(room()).toBe(folded);
  });

for (const platform of ['web', 'macos', 'windows', 'ios', 'android'] as const)
  test(`${platform}: a message folded at its end shows its beginning`, async () => {
    const app = await open('./fold.tsx', {
      platform,
      width: 600,
      height: 420,
    });
    await app.press('label:Show all');
    await app.waitFor('label:Show less');
    await app.press('label:Go on');
    await app.waitFor('text:Later 0');
    const thread = () => app.layout('label:Messages')!;
    const message = `text:${Array.from({ length: 30 }, (_, index) => `Line ${index}`).join('\n')}`;
    // To its end, with its beginning far above the thread.
    await app.scroll('label:Messages', -9000);
    await app.waitFor(message);
    const { y, height } = app.layout(message)!;
    await app.scroll('label:Messages', y + height - thread().y - 200);
    expect(app.layout(message)!.y).toBeLessThan(thread().y - 200);

    await app.press('label:Show less');
    await app.waitFor('label:Show all');
    await app.wait(100);
    const from = app.layout(message)!.y - thread().y;
    expect(from).toBeGreaterThanOrEqual(0);
    expect(from).toBeLessThan(60);
  });
