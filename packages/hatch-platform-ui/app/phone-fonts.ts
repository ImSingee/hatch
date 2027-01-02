/**
 * The Desk's type on iOS and Android. The theme names Nunito, which no phone
 * has. It is registered as the UI starts and there alone, so a desktop keeps
 * its own font and a browser downloads nothing.
 */
import { registerFont } from 'nsh';
import { deskPhone } from '@hatch/ui/surfaces';
import medium from './fonts/nunito-500.ttf?url';
import semibold from './fonts/nunito-600.ttf?url';
import bold from './fonts/nunito-700.ttf?url';
import extrabold from './fonts/nunito-800.ttf?url';

export function loadPhoneFonts(): void {
  if (!deskPhone) return;
  for (const face of [medium, semibold, bold, extrabold])
    registerFont(face).catch((error: unknown) => {
      // Text shows in the system's font.
      console.warn(`The Desk's font was not loaded: ${String(error)}`);
    });
}
