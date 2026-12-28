/** A picture the user picks for an App. */
import { Toast } from '@hatch/ui';
import { base64Of } from '../core/bytes';
import { UiError } from '../core/errors';
import { pickPicture } from '../host/picker';
import { errorText } from './context';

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
