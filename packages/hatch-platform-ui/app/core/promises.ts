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

/** `load`, shared by the calls made while it runs. A later call loads
 * again, so it sees what changed since (the instance's default model,
 * which an administrator may switch or disable). */
export function sharedWhileRunning<T>(
  load: () => Promise<T>,
): () => Promise<T> {
  let running: Promise<T> | null = null;
  return () =>
    (running ??= load().finally(() => {
      running = null;
    }));
}
