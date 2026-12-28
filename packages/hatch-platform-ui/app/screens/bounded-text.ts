import { computed, locale, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { boundedText, grownText, keptText } from '../core/steps';
import type { BoundedText } from '../core/steps';

/** What shows of `text`, which can be long and still grow: without its middle
 * unless `all`. While the user reads away from its end, the same part is left
 * out and no line goes; what comes shows up to a bound, or once they are back
 * at the end. */
export function createBounded(
  text: () => string,
  all: () => boolean = () => false,
) {
  /** What was shown when the user left the end. */
  const left = signal<BoundedText | null>(null);
  let kept = '';
  const whole = computed(() => {
    kept = left() ? keptText(text(), kept) : text();
    return kept;
  });
  const shown = (): BoundedText => {
    if (all()) return boundedText(whole(), Infinity);
    const at = left();
    return at ? grownText(whole(), at) : boundedText(whole());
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
