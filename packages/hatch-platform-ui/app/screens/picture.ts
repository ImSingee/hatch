/**
 * One picture of the instance as a `data:` URL: an address needs the token,
 * which an image cannot carry. Made while the page is.
 */
import { cleanup, effect, signal, untracked } from 'nsh';
import { Toast } from '@hatch/ui';
import { base64Of } from '../core/bytes';
import { UiError } from '../core/errors';
import { pickPicture } from '../host/picker';
import { errorText } from './context';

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
      if (next === shown || next === reading) return;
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

/** The longest side of a picture the instance takes for an App. */
const APP_PICTURE_MAX_DIMENSION = 4096;

/** The picture the user picks for an App, as it is when the instance takes
 * it so, as base64; `null` when they pick none. */
export async function pickedPicture(maxBytes: number): Promise<string | null> {
  const file = await pickPicture(APP_PICTURE_MAX_DIMENSION);
  if (!file) return null;
  if (file.size > maxBytes)
    throw new UiError('invalid', 'The picture is too large.');
  return base64Of(new Uint8Array(await file.arrayBuffer()));
}

/** Says why a picture was not kept. `hint`: what the instance takes. */
export function pictureFailed(title: string, hint: string, error: unknown) {
  Toast.error(
    title,
    error instanceof UiError && error.code === 'invalid'
      ? hint
      : errorText(error),
  );
}
