/** What a widget card shows of the frame that runs the widget. */
export type WidgetFrameState = {
  status: 'loading' | 'ready' | 'error';
  /** The widget handles refreshes: the card offers one. */
  refreshSupported: boolean;
  /** A refresh the card asked for is running. */
  refreshing: boolean;
  /** Ask a ready, refresh-capable widget that is not refreshing to refresh. */
  requestRefresh: () => void;
  /** Start the widget again after an error. */
  retry: () => void;
  /** A new key mounts a fresh frame element. */
  frameKey: string;
  /** What the frame loads; none for a frame the card writes itself. */
  src?: string;
};
