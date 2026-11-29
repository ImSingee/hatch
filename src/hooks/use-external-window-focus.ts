import { useEffect } from 'react';
import { useEventCallback } from './use-latest-committed';

const FOCUS_POLL_MS = 100;

/**
 * Whether focus is anywhere in this document tree. While an iframe has focus,
 * the parent document's own `hasFocus()` can stay true even when the browser
 * window is inactive, so ask that frame's document instead. Apps are framed
 * same-origin; for a cross-origin frame the parent answer is the only one the
 * browser exposes here.
 */
function documentTreeHasFocus() {
  const active = document.activeElement;
  if (active instanceof HTMLIFrameElement) {
    try {
      return active.contentDocument?.hasFocus() ?? document.hasFocus();
    } catch {
      return document.hasFocus();
    }
  }
  return document.hasFocus();
}

/**
 * Runs `action` when the browser window regains focus after focus left the
 * document tree altogether. Focus entering a same-origin iframe keeps that
 * frame focused, so it is not an external focus change. The iframe may receive
 * the later OS-level blur/focus events itself, so poll rather than relying on
 * the parent window's focus events.
 */
export function useExternalWindowFocus(action: () => void, enabled = true) {
  const onExternalFocus = useEventCallback(() => {
    if (enabled) action();
  });

  useEffect(() => {
    if (!enabled) return;
    let hadDocumentFocus = documentTreeHasFocus();
    const checkFocus = () => {
      const focused = documentTreeHasFocus();
      if (focused === hadDocumentFocus) return;
      hadDocumentFocus = focused;
      if (focused) onExternalFocus();
    };

    const interval = setInterval(checkFocus, FOCUS_POLL_MS);
    return () => clearInterval(interval);
  }, [enabled, onExternalFocus]);
}
