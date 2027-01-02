/**
 * Loading a page again whose deployment no longer fits the App's Data Tables.
 *
 * In a Hatch window the shell does it: it knows of the new deployment and
 * tells the user. A page opened on its own (a browser tab, a home screen
 * icon) has no shell, so it does it itself.
 */

/** The platform's error code for it, and the header that carries one. */
const STALE_CODE = 'ops.dataTable.clientStale';
const ERROR_CODE_HEADER = 'hatch-error-code';

/**
 * Whether the platform says that the client's deployment no longer fits the
 * App's Data Tables: only loading the App again helps, not another try.
 */
export function isStaleAnswer(response: Response): boolean {
  return response.headers.get(ERROR_CODE_HEADER) === STALE_CODE;
}

const RELOADED_KEY = 'hatch.data.reloaded';
/** A page that is still stale after a reload waits this long for the next. */
const RELOAD_AGAIN_MS = 60_000;

/** Whether the user is in a field that has text, which a reload would lose. */
function editing(): boolean {
  const active = document.activeElement as
    | (HTMLElement & { value?: unknown })
    | null;
  if (!active) return false;
  if (active.isContentEditable) return Boolean(active.textContent?.trim());
  return (
    (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') &&
    typeof active.value === 'string' &&
    active.value !== ''
  );
}

/** Notes the reload, unless this deployment's page was just loaded again. */
function mayReload(deploymentId: string): boolean {
  try {
    const last = JSON.parse(sessionStorage.getItem(RELOADED_KEY) ?? 'null') as {
      id?: unknown;
      at?: unknown;
    } | null;
    if (
      last?.id === deploymentId &&
      typeof last.at === 'number' &&
      Math.abs(Date.now() - last.at) < RELOAD_AGAIN_MS
    )
      return false;
    sessionStorage.setItem(
      RELOADED_KEY,
      JSON.stringify({ id: deploymentId, at: Date.now() }),
    );
    return true;
  } catch {
    // Without a note of it, a stale copy could reload for ever.
    return false;
  }
}

let pending = false;

/**
 * The platform refused `deploymentId`'s page as stale: loads it again, once
 * the user has left the field they write in. Does nothing in a frame or
 * outside a browser.
 */
export function reloadStalePage(deploymentId: string): void {
  if (
    pending ||
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    window.parent !== window
  )
    return;
  pending = true;
  const attempt = () => {
    if (editing()) return;
    document.removeEventListener('focusout', later);
    pending = false;
    if (mayReload(deploymentId)) window.location.reload();
  };
  // The focus may only move on to the next field.
  const later = () => void setTimeout(attempt);
  document.addEventListener('focusout', later);
  attempt();
}
