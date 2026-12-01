/**
 * Back on an App's screen on Android, from the back gesture or the back
 * button in the row above the App (`AppControls`): both do the same.
 */
export type AppBack = {
  /** The App when it runs natively; `null` for a web App. */
  nativeId: string | null;
  /** Asks the native App to go back a page; true when it did. */
  askApp: (appId: string) => Promise<boolean>;
  /**
   * The App answers later: whether the screen is still on the visit (focus)
   * the back started in, not gone or gone and back again.
   */
  isFocused: () => boolean;
  canLeave: () => boolean;
  leave: () => void;
};

/**
 * A native App steps back through its own pages first, and the screen is
 * left only when it has none. A web App leaves through `leave` at once:
 * `useWebHistoryBack` intercepts that to step through the page's history.
 */
export async function appBack(back: AppBack): Promise<void> {
  if (!back.nativeId) {
    back.leave();
    return;
  }
  const handled = await back.askApp(back.nativeId);
  if (!handled && back.isFocused() && back.canLeave()) back.leave();
}
