import { useEffect } from 'react';
import { useEventCallback } from './use-latest-committed';

const FOCUS_POLL_MS = 100;

/**
 * Runs `action` when the browser window regains focus after focus left the
 * document altogether. `document.hasFocus()` stays true when focus enters a
 * same-origin iframe, so that internal move is not an external focus change.
 * The iframe may receive the later OS-level blur/focus events itself, so poll
 * rather than relying on the parent window's focus events.
 */
export function useExternalWindowFocus(action: () => void, enabled = true) {
  const onExternalFocus = useEventCallback(() => {
    if (enabled) action();
  });

  useEffect(() => {
    if (!enabled) return;
    let hadDocumentFocus = document.hasFocus();
    const checkFocus = () => {
      const focused = document.hasFocus();
      if (focused === hadDocumentFocus) return;
      hadDocumentFocus = focused;
      if (focused) onExternalFocus();
    };

    const interval = setInterval(checkFocus, FOCUS_POLL_MS);
    return () => clearInterval(interval);
  }, [enabled, onExternalFocus]);
}
