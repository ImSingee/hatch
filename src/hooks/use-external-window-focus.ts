import { useEffect } from 'react';
import { useEventCallback } from './use-latest-committed';

/**
 * Runs `action` when the browser window regains focus after focus left the
 * document altogether. Clicking into a same-origin iframe blurs the window
 * without leaving the document, so it is not an external focus change.
 */
export function useExternalWindowFocus(action: () => void, enabled = true) {
  const onExternalFocus = useEventCallback(() => {
    if (enabled) action();
  });

  useEffect(() => {
    let externallyBlurred = false;
    let blurCheck: ReturnType<typeof setTimeout> | undefined;

    const onBlur = () => {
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

    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      if (blurCheck !== undefined) clearTimeout(blurCheck);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, [onExternalFocus]);
}
