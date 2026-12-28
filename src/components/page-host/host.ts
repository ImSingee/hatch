/**
 * A Hatch client shows the pages only this web UI has (such as the one that
 * adds a passkey) inside its app, in a view that announces itself with a
 * `HatchPage/<n>` token in the user agent (contract 1.10,
 * `docs/platform-ui-host.md`). The client's own screens and back button are
 * around it, so the page is drawn alone. The token only picks that layout:
 * nothing on the server reads it and it grants nothing.
 */
const PAGE_HOST = /\bHatchPage\/\d+\b/;

export function isPageHost(userAgent = globalThis.navigator?.userAgent) {
  return typeof userAgent === 'string' && PAGE_HOST.test(userAgent);
}
