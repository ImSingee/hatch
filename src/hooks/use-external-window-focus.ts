import { useEffect } from 'react';
import { useEventCallback } from './use-latest-committed';

const FRAME_SCAN_MS = 100;

/**
 * Runs `action` when the browser window regains focus after focus left the
 * document altogether. Clicking into a same-origin iframe blurs the parent
 * window without leaving the document, so it is not an external focus change.
 * Once focus is inside the frame, later OS-level blur/focus events can be
 * delivered to that frame alone; observe the focused frame as well.
 */
export function useExternalWindowFocus(action: () => void, enabled = true) {
  const onExternalFocus = useEventCallback(() => {
    if (enabled) action();
  });

  useEffect(() => {
    if (!enabled) return;
    let externallyBlurred = false;
    let blurCheck: ReturnType<typeof setTimeout> | undefined;
    let frameWindow: Window | null = null;

    const onBlur = () => {
      attachToFocusedFrame();
      if (blurCheck !== undefined) clearTimeout(blurCheck);
      // `document.hasFocus()` still answers for the old focus target during
      // the blur event itself, and stays true when focus only entered a frame.
      blurCheck = setTimeout(() => {
        externallyBlurred = !document.hasFocus();
      }, 0);
    };
    const onFocus = () => {
      if (blurCheck !== undefined) clearTimeout(blurCheck);
      const wasExternal = externallyBlurred;
      externallyBlurred = false;
      if (wasExternal) onExternalFocus();
    };

    const detachFrame = () => {
      frameWindow?.removeEventListener('blur', onBlur);
      frameWindow?.removeEventListener('focus', onFocus);
      frameWindow = null;
    };
    function attachToFocusedFrame() {
      const active = document.activeElement;
      const next =
        active instanceof HTMLIFrameElement ? active.contentWindow : null;
      if (next === frameWindow) return;
      detachFrame();
      if (!next) return;
      try {
        next.addEventListener('blur', onBlur);
        next.addEventListener('focus', onFocus);
        frameWindow = next;
      } catch {
        // A cross-origin frame does not expose its events here. Apps are
        // currently framed same-origin.
      }
    }

    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    attachToFocusedFrame();
    const scan = setInterval(attachToFocusedFrame, FRAME_SCAN_MS);

    return () => {
      if (blurCheck !== undefined) clearTimeout(blurCheck);
      clearInterval(scan);
      detachFrame();
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, [enabled, onExternalFocus]);
}
