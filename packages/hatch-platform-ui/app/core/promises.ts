/** Promise helpers for loads the screens share. */

/** `load`, run once at a time: a call while it runs gets the same
 * promise. */
export function oneAtATime<T>(load: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null;
  return () => {
    running ??= load().finally(() => {
      running = null;
    });
    return running;
  };
}

/** `load`'s result once it finds one: calls while it runs share it, and
 * `null` or a failure is not kept, so the next call looks again (a model
 * configured after the first look). */
export function keptOnceFound<T>(
  load: () => Promise<T | null>,
): () => Promise<T | null> {
  let kept: Promise<T | null> | null = null;
  return () => {
    const current: Promise<T | null> = (kept ??= load().then(
      (value) => {
        if (value === null && kept === current) kept = null;
        return value;
      },
      (error: unknown) => {
        if (kept === current) kept = null;
        throw error;
      },
    ));
    return current;
  };
}
