/**
 * The UI's own shortcuts while an App has the keyboard: a key pressed inside
 * a frame never reaches the page around it.
 */
import {
  keyboardEventChord,
  resolveKeyboardChord,
} from '../../../packages/hatch-manifest/src/keyboard-shortcut';
import { UI_CHORDS } from '../../../packages/hatch-platform-ui/app/host/contract';

const apple = (): boolean =>
  /mac|iphone|ipad|ipod/i.test(
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ?? navigator.platform,
  );

/**
 * Gives the page each press in `win`, or in a frame of its own origin inside
 * it, that is one of `UI_CHORDS`: on the App's view, as if it had been
 * pressed there. What the UI takes, the App does not get. `app` answers where
 * the App shows and which chords it keeps for itself; `null`: nowhere.
 *
 * In the capture phase of the window, the first stop of a key press, so that
 * the App cannot swallow it by accident.
 */
export function listenForKeys(
  win: Window,
  app: () => { view: HTMLElement; reserved: readonly string[] } | null,
): void {
  const heard = new WeakSet<Window>();
  const listenIn = (frame: Window) => {
    if (heard.has(frame)) return;
    heard.add(frame);
    frame.addEventListener('keydown', onKey, true);
    // `load` does not bubble, but it is captured.
    frame.document.addEventListener('load', inside, true);
    for (const one of frame.document.querySelectorAll('iframe')) into(one);
  };
  const into = (target: unknown) => {
    const { contentDocument, contentWindow } =
      target as Partial<HTMLIFrameElement>;
    if (contentDocument && contentWindow) listenIn(contentWindow);
  };
  const inside = ({ target }: Event) => into(target);
  const onKey = (press: KeyboardEvent) => {
    // An input method has the key.
    if (press.isComposing) return;
    const chord = keyboardEventChord(press);
    const mac = apple();
    const is = (text: string) => resolveKeyboardChord(text, mac) === chord;
    if (chord === null || !UI_CHORDS.some(is)) return;
    const shown = app();
    if (!shown || shown.reserved.some(is)) return;
    const { key, code, ctrlKey, metaKey, altKey, shiftKey, repeat } = press;
    const again = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key,
      code,
      ctrlKey,
      metaKey,
      altKey,
      shiftKey,
      repeat,
    });
    if (shown.view.dispatchEvent(again)) return;
    press.preventDefault();
    press.stopImmediatePropagation();
  };
  listenIn(win);
}
