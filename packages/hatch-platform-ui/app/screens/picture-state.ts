/**
 * One picture of the instance as a `data:` URL: an address needs the token,
 * which an image cannot carry. Made while the page is.
 */
import { cleanup, effect, signal, untracked } from 'nsh';

/** `path`: where it is, which changes with the picture; `null` without one.
 * It is asked again after every read of the page, so one that could not be
 * read is tried again then. */
export function createPicture(
  path: () => string | null,
  load: (path: string, stop: AbortSignal) => Promise<string | null>,
): () => string | null {
  const controller = new AbortController();
  cleanup(() => controller.abort());
  const picture = signal<string | null>(null);
  let shown: string | null = null;
  let reading: string | null = null;
  effect(() => {
    const next = path();
    untracked(() => {
      if (next === null) {
        shown = reading = null;
        picture.set(null);
        return;
      }
      if (next === shown) {
        // One asked for since is no longer wanted.
        reading = null;
        return;
      }
      if (next === reading) return;
      reading = next;
      load(next, controller.signal)
        .then(
          (image) => {
            // One that was asked for later has its place.
            if (reading !== next) return;
            shown = next;
            picture.set(image);
          },
          () => undefined,
        )
        .finally(() => {
          if (reading === next) reading = null;
        });
    });
  });
  return picture;
}
