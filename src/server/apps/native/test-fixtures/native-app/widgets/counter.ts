/**
 * A web widget beside the native frontend (`runtime` absent, so `web`): the
 * Desk loads its own script, as before native widgets existed.
 */
export function mount(element: HTMLElement): () => void {
  element.textContent = 'Counter';
  return () => {
    element.textContent = '';
  };
}
