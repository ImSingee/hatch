import { locale, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { boundedText, grownText } from '../core/steps';
import type { BoundedText } from '../core/steps';

/** What shows of `text`, which can be long and still grow: without its middle
 * unless `all`, and with the same part left out while the user reads away
 * from its end. */
export function createBounded(
  text: () => string,
  all: () => boolean = () => false,
) {
  /** What was shown when the user left the end. */
  const left = signal<BoundedText | null>(null);
  const shown = (): BoundedText => {
    const now = text();
    if (all()) return boundedText(now, Infinity);
    const at = left();
    // Another text than the one it was cut from has nothing to keep in place.
    return at && now.startsWith(at.start)
      ? grownText(now, at)
      : boundedText(now);
  };
  return {
    shown,
    /** Says how much is left out; `undefined` when nothing is. */
    gap: () =>
      shown().hidden > 0
        ? t('chat.step.hidden', {
            count: new Intl.NumberFormat(locale()).format(shown().hidden),
          })
        : undefined,
    onEnd: (atEnd: boolean) => left.set(atEnd ? null : untracked(shown)),
  };
}
