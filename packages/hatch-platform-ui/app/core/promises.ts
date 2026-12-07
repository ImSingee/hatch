/** Promise helpers for loads the screens share. */

/** `load`, run once at a time, and never older than the call: a call
 * while it runs gets a run that starts once it ends (calls meanwhile share
 * that one), so what changed before the call is in its answer. */
export function oneAtATime<T>(load: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null;
  let next: Promise<T> | null = null;
  const start = () => {
    const run: Promise<T> = load().finally(() => {
      if (running === run) running = null;
    });
    running = run;
    return run;
  };
  return () => {
    if (!running) return start();
    next ??= running
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        next = null;
        return start();
      });
    return next;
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
