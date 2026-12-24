import { expect, open, test } from 'nsh/test';

const HEIGHT = 844;
const KEYBOARD = 300;

for (const platform of ['ios', 'android'] as const)
  test(`${platform}: a page that fills leaves the keyboard room, on iOS not under a host's view`, async () => {
    const start = async (keyboardHeight: number) => {
      const app = await open('./keyboard.tsx', {
        platform,
        height: HEIGHT,
        safeArea: { top: 47, bottom: 34 },
        keyboardHeight,
      });
      const end = (text: string) => {
        const box = app.layout(`text:${text}`)!;
        return Math.round(box.y + box.height);
      };
      return { app, end };
    };
    const without = await start(0);
    const rest = without.end('Own end');
    const { app, end } = await start(KEYBOARD);
    expect(rest).toBeGreaterThan(HEIGHT - KEYBOARD);
    expect(end('Own end')).toBe(HEIGHT - KEYBOARD);

    await app.press('label:Hosted');
    await app.waitFor('text:A view of the host');
    expect(end('Hosted end')).toBe(
      platform === 'ios' ? rest : HEIGHT - KEYBOARD,
    );

    // The view is gone: the page's own content needs the room again.
    await app.press('label:Close the view');
    expect(end('Hosted end')).toBe(HEIGHT - KEYBOARD);
  });
