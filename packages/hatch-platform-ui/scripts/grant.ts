/**
 * Comparing NSH capability grants (`nsh.json` `capabilities`), as the
 * instance's build checks the package it signs and as the native cores
 * check a served package against the host's grant (`PlatformUiCheck`,
 * `docs/platform-ui-host.md`, "The grant it runs under"). The Swift and
 * Kotlin cores read grants the same way.
 *
 * Pure: no `nsh` or Node import.
 */

type Json = unknown;

function isObject(value: Json): value is Record<string, Json> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A leaf that grants nothing: absent, `null`, `false` or an empty list. */
function emptyLeaf(value: Json): boolean {
  return (
    value === undefined ||
    value === null ||
    value === false ||
    (Array.isArray(value) && value.length === 0)
  );
}

/**
 * The first thing `declared` allows that `grant` does not, as a path
 * (`fs.read`, `webview`), or `null` when `grant` covers all of it.
 *
 * A section (an object) is a grant by being there, even empty: NSH allows
 * web views for `webview: {}`. Inside one, an absent leaf is the same as
 * `false` or `[]`. A list is covered item by item, and by a `*` in the
 * grant's list. Anything else must be equal. A package that declares no
 * object at all may do anything, so nothing covers it.
 */
export function grantExcess(
  declared: Json,
  grant: Json,
  at = '',
): string | null {
  const here = at || 'capabilities';
  // No declaration at all lets a package do anything.
  if (!at && !isObject(declared)) return here;
  if (isObject(declared)) {
    if (!isObject(grant)) return here;
    for (const key of Object.keys(declared).sort()) {
      const excess = grantExcess(
        declared[key],
        grant[key],
        at ? `${at}.${key}` : key,
      );
      if (excess) return excess;
    }
    return null;
  }
  if (emptyLeaf(declared)) return null;
  if (Array.isArray(declared)) {
    if (!Array.isArray(grant)) return here;
    if (grant.includes('*')) return null;
    const allowed = new Set(grant.map((item) => JSON.stringify(item)));
    return declared.every((item) => allowed.has(JSON.stringify(item)))
      ? null
      : here;
  }
  return declared === grant ? null : here;
}

/** Whether two grants allow exactly the same, whatever their spelling. */
export function sameGrant(a: Json, b: Json): boolean {
  return grantExcess(a, b) === null && grantExcess(b, a) === null;
}
