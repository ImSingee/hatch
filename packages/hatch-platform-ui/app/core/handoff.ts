/**
 * Signing a web view in to the instance as the user's session, as the
 * Mobile app's surfaces do (`AuthService.CreateHandoff`): the view posts
 * the one-use ticket to the handoff address in a form, the instance sets
 * its cookie and answers with its completion page, and the view then loads
 * the page it shows. The ticket never goes in an address, and the view
 * keeps no cookie after it closes (`incognito`).
 */
import { UiError } from './errors';
import { record } from './types';

export type Handoff = {
  /** Where the ticket is posted, on the instance. */
  url: string;
  ticket: string;
  /** The page the instance answers with once the view is signed in. */
  completionUrl: string;
};

const TICKET = /^[A-Za-z0-9._~+/=-]{1,1024}$/;
const HANDOFF_PATH = /^\/api\/auth\/handoffs(?:\/[A-Za-z0-9_-]*)?$/;

function sameOrigin(value: unknown, origin: string): URL | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value, `${origin}/`);
    return url.origin === new URL(origin).origin ? url : null;
  } catch {
    return null;
  }
}

/** Reads `CreateHandoff`'s answer: both addresses on the instance. */
export function readHandoff(value: unknown, origin: string): Handoff {
  const url = record(value) ? sameOrigin(value.url, origin) : null;
  const completion = record(value)
    ? sameOrigin(value.completionUrl, origin)
    : null;
  const ticket = record(value) ? value.ticket : null;
  if (
    !url ||
    !HANDOFF_PATH.test(url.pathname) ||
    url.search ||
    !completion ||
    typeof ticket !== 'string' ||
    !TICKET.test(ticket)
  )
    throw new UiError('invalid_response', 'The instance sent no handoff.');
  return { url: url.href, ticket, completionUrl: completion.href };
}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        character
      ] ?? character,
  );

/** The page a web view loads (on the instance's origin) to post the
 * ticket: a form that submits itself once the page has loaded (Android's
 * WebView folds a navigation begun during a load into it and never reports
 * the completion page's load). Its referrer policy is `same-origin`: with
 * `no-referrer` the POST carries `Origin: null`, which the instance refuses
 * (`Wrong instance origin`), as WebKit does it. */
export function handoffPage(handoff: Handoff): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="same-origin"></head><body><form method="post" action="${escapeHtml(handoff.url)}" enctype="application/x-www-form-urlencoded"><input type="hidden" name="ticket" value="${escapeHtml(handoff.ticket)}"></form><script>addEventListener('load',function(){document.forms[0].submit()})</script></body></html>`;
}

/** Whether the view has reached the completion page: it is signed in. */
export function handoffCompleted(url: string, handoff: Handoff): boolean {
  try {
    const at = new URL(url);
    const done = new URL(handoff.completionUrl);
    return at.origin === done.origin && at.pathname === done.pathname;
  } catch {
    return false;
  }
}
