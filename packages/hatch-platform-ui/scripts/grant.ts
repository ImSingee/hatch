/**
 * Check 5 of `docs/platform-ui-host.md` ("Capabilities"), as the instance's
 * build makes it on the package it signs and as the native cores make it
 * (`PlatformUiCheck` in Swift and Kotlin) on a served package: read the
 * package header strictly, then compare the capabilities it declares with
 * a grant the way NSH 0.7.0 reads both. The doc's "How check 5 reads
 * capabilities" lists every leaf; `grant-vectors.json` holds the vectors
 * all three run, and `packages/hatch-nshpkg/tests/platform_ui_grant.rs`
 * checks those against NSH's own parse and permission checks.
 *
 * Pure: no `nsh` or Node import.
 */

type Json = unknown;

// ---------------------------------------------------------------- reading

/** A JSON number written with a fraction or exponent, or out of range. */
export class JsonNonInteger {
  constructor(readonly text: string) {}
}

export type StrictJson =
  | { ok: true; value: Json }
  | { ok: false; duplicate: string | null };

/**
 * JSON as RFC 8259 writes it, and nothing more: no comments, quotes other
 * than `"`, trailing commas, byte order mark, lone surrogate or nesting
 * past 128 (NSH's own reader's limit). An object with a key twice, after
 * escapes are decoded, is refused with the path of the second
 * (`capabilities.fs`, `capabilities.network.http[0].host`): readers keep
 * either copy, so the bytes say two things. A whole number up to 2^53 is a
 * number; any other is a `JsonNonInteger`. Objects have no prototype.
 */
export function readStrictJson(text: string): StrictJson {
  let i = 0;
  const fail = (duplicate: string | null = null): never => {
    throw new StrictJsonError(duplicate);
  };
  const ws = () => {
    while (i < text.length && ' \t\n\r'.includes(text[i]!)) i++;
  };
  const expect = (literal: string) => {
    if (text.startsWith(literal, i)) i += literal.length;
    else fail();
  };
  const hex4 = (): number => {
    const digits = text.slice(i, i + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(digits)) fail();
    i += 4;
    return parseInt(digits, 16);
  };
  const string = (): string => {
    expect('"');
    let out = '';
    for (;;) {
      if (i >= text.length) fail();
      const c = text.charCodeAt(i++);
      if (c === 0x22) return out;
      if (c < 0x20) fail();
      if (c !== 0x5c) {
        out += String.fromCharCode(c);
        continue;
      }
      const e = text[i++];
      const simple = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f' };
      const more = { n: '\n', r: '\r', t: '\t' };
      const plain = { ...simple, ...more }[e as keyof typeof simple];
      if (plain !== undefined) {
        out += plain;
        continue;
      }
      if (e !== 'u') fail();
      const unit = hex4();
      if (unit >= 0xdc00 && unit <= 0xdfff) fail();
      if (unit >= 0xd800 && unit <= 0xdbff) {
        expect('\\u');
        const low = hex4();
        if (low < 0xdc00 || low > 0xdfff) fail();
        out += String.fromCharCode(unit, low);
      } else out += String.fromCharCode(unit);
    }
  };
  const value = (path: string, depth: number): Json => {
    ws();
    const c = text[i];
    if (c === '{' || c === '[') {
      if (depth >= 128) fail();
      i++;
      ws();
      if (c === '[') {
        const items: Json[] = [];
        if (text[i] === ']') {
          i++;
          return items;
        }
        for (;;) {
          items.push(value(`${path}[${items.length}]`, depth + 1));
          ws();
          if (text[i] === ']') {
            i++;
            return items;
          }
          expect(',');
        }
      }
      const members = Object.create(null) as Record<string, Json>;
      const seen = new Set<string>();
      if (text[i] === '}') {
        i++;
        return members;
      }
      for (;;) {
        ws();
        const key = string();
        const at = path ? `${path}.${key}` : key;
        if (seen.has(key)) fail(at);
        seen.add(key);
        ws();
        expect(':');
        members[key] = value(at, depth + 1);
        ws();
        if (text[i] === '}') {
          i++;
          return members;
        }
        expect(',');
      }
    }
    if (c === '"') return string();
    for (const [word, literal] of LITERALS)
      if (text.startsWith(word, i)) {
        i += word.length;
        return literal;
      }
    const number = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(
      text.slice(i),
    );
    if (!number) return fail();
    i += number[0].length;
    const whole = Number(number[0]);
    return /^(?:0|[1-9][0-9]*)$/.test(number[0]) && Number.isSafeInteger(whole)
      ? whole
      : new JsonNonInteger(number[0]);
  };
  try {
    const result = value('', 0);
    ws();
    if (i !== text.length) fail();
    return { ok: true, value: result };
  } catch (error) {
    if (error instanceof StrictJsonError)
      return { ok: false, duplicate: error.duplicate };
    throw error;
  }
}

const LITERALS = [
  ['true', true],
  ['false', false],
  ['null', null],
] as const;

class StrictJsonError extends Error {
  constructor(readonly duplicate: string | null) {
    super('not strict JSON');
  }
}

export type PackageCapabilities =
  | { ok: true; capabilities: Json }
  | { ok: false; refusal: 'unreadableHeader' | 'undeclaredCapabilities' }
  | { ok: false; refusal: 'duplicateKey'; path: string };

/**
 * The capabilities a package's header declares. The header is read
 * without checking its signature: pass only bytes the trust store
 * verified, whose signature covers it.
 */
export function packageCapabilities(bytes: Uint8Array): PackageCapabilities {
  // `NSHP`, format 1 (u16 LE), 2 reserved bytes, the header's length (u32
  // LE), the header (UTF-8 JSON), the files, a 64-byte signature.
  const unreadable = { ok: false, refusal: 'unreadableHeader' } as const;
  if (
    bytes.length < 12 ||
    String.fromCharCode(...bytes.subarray(0, 4)) !== 'NSHP' ||
    bytes[4] !== 1 ||
    bytes[5] !== 0
  )
    return unreadable;
  const length =
    bytes[8]! | (bytes[9]! << 8) | (bytes[10]! << 16) | (bytes[11]! * 2 ** 24);
  if (length > 16 << 20 || 12 + length > bytes.length - 64) return unreadable;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(12, 12 + length),
    );
  } catch {
    return unreadable;
  }
  return headerCapabilities(text);
}

/** {@link packageCapabilities} for a header's JSON text. */
export function headerCapabilities(text: string): PackageCapabilities {
  const header = readStrictJson(text);
  if (!header.ok)
    return header.duplicate === null
      ? { ok: false, refusal: 'unreadableHeader' }
      : { ok: false, refusal: 'duplicateKey', path: header.duplicate };
  if (!isObject(header.value))
    return { ok: false, refusal: 'unreadableHeader' };
  if (!Object.hasOwn(header.value, 'capabilities'))
    return { ok: false, refusal: 'undeclaredCapabilities' };
  return { ok: true, capabilities: header.value.capabilities };
}

// -------------------------------------------------------------- the model

/**
 * The keys NSH 0.7.0 reads in each object of `capabilities` (`access.rs`,
 * `Capabilities::parse`), in its order. `grant-vectors.json` names them
 * too, and NSH's tests there compare them with what NSH reads.
 */
export const CAPABILITY_KEYS = {
  capabilities: [
    'windows',
    'network',
    'webview',
    'statusBar',
    'clipboard',
    'picker',
    'share',
    'speech',
    'notifications',
    'audio',
    'application',
    'homeDir',
    'openUrl',
    'process',
    'fs',
    'host',
  ],
  network: ['hosts', 'http', 'sockets'],
  'network.http[]': [
    'host',
    'methods',
    'scheme',
    'schemes',
    'port',
    'paths',
    'pathPrefix',
    'pathPrefixes',
    'path_prefixes',
  ],
  webview: ['hosts', 'input', 'media', 'runtimeOrigin'],
  openUrl: ['schemes'],
  process: ['execute', 'exit', 'env'],
  fs: ['read', 'write'],
  windows: ['kinds', 'levels', 'max', 'overlay'],
} as const;

const FLAGS = [
  'statusBar',
  'clipboard',
  'picker',
  'share',
  'speech',
  'notifications',
  'audio',
  'application',
  'homeDir',
] as const;

/** Every one of a list (`ALL`) or the names listed. */
const ALL = 'all';
type Some = readonly string[] | typeof ALL;

/** What a declaration or grant allows, as NSH 0.7.0 reads it. */
interface Grant {
  windows: null | {
    kinds: Some;
    levels: Some;
    max: number | null;
    overlay: boolean;
  };
  network: {
    hosts: readonly string[];
    http: readonly { host: string; key: string }[];
    sockets: readonly string[];
  };
  webview: null | {
    hosts: readonly string[];
    input: boolean;
    media: readonly string[];
    runtimeOrigin: boolean;
  };
  flags: Record<(typeof FLAGS)[number], boolean>;
  openUrl: null | Some;
  process: {
    execute: readonly string[];
    exit: boolean;
    env: readonly string[];
  };
  fs: { read: readonly string[]; write: readonly string[] };
  host: readonly string[];
}

class Refused extends Error {
  constructor(readonly path: string) {
    super(path);
  }
}

function isObject(value: Json): value is Record<string, Json> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own(object: Record<string, Json>, key: string): Json {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

/**
 * An object of `keys` at `path` (`''`: `capabilities` itself): no object
 * is refused at `path`, another key at its own.
 */
function section(
  value: Json,
  path: string,
  keys: readonly string[],
): Record<string, Json> {
  if (!isObject(value)) throw new Refused(path || 'capabilities');
  const unknown = Object.keys(value)
    .filter((key) => !keys.includes(key))
    .sort();
  if (unknown.length)
    throw new Refused(path ? `${path}.${unknown[0]}` : unknown[0]!);
  return value;
}

function flag(value: Json, path: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new Refused(path);
  return value;
}

function names(value: Json, path: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string'))
    throw new Refused(path);
  return value as string[];
}

/** A list where none listed means every one. */
function someOrAll(value: Json, path: string): Some {
  const list = names(value, path);
  return list.length ? list : ALL;
}

function sortedJson(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(',')}]`;
  if (isObject(value))
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${sortedJson(value[k])}`)
      .join(',')}}`;
  if (value instanceof JsonNonInteger) return value.text;
  return JSON.stringify(value);
}

function readGrant(value: Json): Grant {
  const caps = section(value, '', CAPABILITY_KEYS.capabilities);
  const get = (key: string) => own(caps, key);

  let windows: Grant['windows'] = null;
  const w = get('windows');
  if (w === true)
    windows = { kinds: ALL, levels: ALL, max: null, overlay: false };
  else if (w !== undefined && w !== false) {
    const s = section(w, 'windows', CAPABILITY_KEYS.windows);
    const max = own(s, 'max');
    if (
      max !== undefined &&
      !(
        typeof max === 'number' &&
        Number.isInteger(max) &&
        max >= 0 &&
        max <= 0xffffffff
      )
    )
      throw new Refused('windows.max');
    windows = {
      kinds: someOrAll(own(s, 'kinds'), 'windows.kinds'),
      levels: someOrAll(own(s, 'levels'), 'windows.levels'),
      max: max === undefined ? null : max,
      overlay: flag(own(s, 'overlay'), 'windows.overlay'),
    };
  }

  const n =
    get('network') === undefined
      ? {}
      : section(get('network'), 'network', CAPABILITY_KEYS.network);
  const http = own(n, 'http');
  if (http !== undefined && !Array.isArray(http))
    throw new Refused('network.http');
  const network: Grant['network'] = {
    hosts: names(own(n, 'hosts'), 'network.hosts'),
    http: ((http as Json[] | undefined) ?? []).map((entry) => {
      // An entry is refused whole, at the list: NSH drops it whole.
      const keys: readonly string[] = CAPABILITY_KEYS['network.http[]'];
      if (!isObject(entry) || Object.keys(entry).some((k) => !keys.includes(k)))
        throw new Refused('network.http');
      const e = entry;
      const host = own(e, 'host');
      if (typeof host !== 'string') throw new Refused('network.http');
      return { host, key: sortedJson(e) };
    }),
    sockets: names(own(n, 'sockets'), 'network.sockets'),
  };

  let webview: Grant['webview'] = null;
  if (get('webview') !== undefined) {
    const s = section(get('webview'), 'webview', CAPABILITY_KEYS.webview);
    webview = {
      hosts: names(own(s, 'hosts'), 'webview.hosts'),
      input: flag(own(s, 'input'), 'webview.input'),
      media: names(own(s, 'media'), 'webview.media'),
      runtimeOrigin: flag(own(s, 'runtimeOrigin'), 'webview.runtimeOrigin'),
    };
  }

  const flags = Object.fromEntries(
    FLAGS.map((key) => [key, flag(get(key), key)]),
  ) as Grant['flags'];

  let openUrl: Grant['openUrl'] = null;
  const o = get('openUrl');
  if (o === true) openUrl = ALL;
  else if (o !== undefined && o !== false) {
    const s = section(o, 'openUrl', CAPABILITY_KEYS.openUrl);
    const schemes = someOrAll(own(s, 'schemes'), 'openUrl.schemes');
    openUrl =
      schemes === ALL ? ALL : schemes.map((scheme) => asciiLower(scheme));
  }

  const p =
    get('process') === undefined
      ? {}
      : section(get('process'), 'process', CAPABILITY_KEYS.process);
  const f =
    get('fs') === undefined ? {} : section(get('fs'), 'fs', CAPABILITY_KEYS.fs);
  const h = get('host');

  return {
    windows,
    network,
    webview,
    flags,
    openUrl,
    process: {
      execute: names(own(p, 'execute'), 'process.execute'),
      exit: flag(own(p, 'exit'), 'process.exit'),
      env: names(own(p, 'env'), 'process.env'),
    },
    fs: {
      read: names(own(f, 'read'), 'fs.read'),
      write: names(own(f, 'write'), 'fs.write'),
    },
    host: h === true ? ['*'] : h === false ? [] : names(h, 'host'),
  };
}

function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** Every name listed is listed in `grant` too. */
function listed(declared: readonly string[], grant: readonly string[]) {
  return declared.every((name) => grant.includes(name));
}

/** As `listed`, but every one of a list covers any of it. */
function some(declared: Some, grant: Some): boolean {
  if (grant === ALL) return true;
  return declared !== ALL && listed(declared, grant);
}

/** Host patterns: listed, or `*` in the grant. */
function hosts(declared: readonly string[], grant: readonly string[]) {
  return grant.includes('*') || listed(declared, grant);
}

/** `nsh/host` functions: a name, or a prefix ending in `*`. */
function hostFunctions(declared: readonly string[], grant: readonly string[]) {
  return declared.every((name) => {
    const wanted = name.endsWith('*') ? name.slice(0, -1) : name;
    return grant.some((g) =>
      g.endsWith('*') ? wanted.startsWith(g.slice(0, -1)) : g === name,
    );
  });
}

/** The first path where `d` allows what `g` does not, in NSH's order. */
function excess(d: Grant, g: Grant): string | null {
  if (d.windows) {
    if (!g.windows) return 'windows';
    if (!some(d.windows.kinds, g.windows.kinds)) return 'windows.kinds';
    if (!some(d.windows.levels, g.windows.levels)) return 'windows.levels';
    if (
      g.windows.max !== null &&
      (d.windows.max === null || d.windows.max > g.windows.max)
    )
      return 'windows.max';
    if (d.windows.overlay && !g.windows.overlay) return 'windows.overlay';
  }
  if (!hosts(d.network.hosts, g.network.hosts)) return 'network.hosts';
  const httpCovered = d.network.http.every(
    (entry) =>
      hosts([entry.host], g.network.hosts) ||
      g.network.http.some((other) => other.key === entry.key),
  );
  if (!httpCovered) return 'network.http';
  if (!listed(d.network.sockets, g.network.sockets)) return 'network.sockets';
  if (d.webview) {
    if (!g.webview) return 'webview';
    if (!hosts(d.webview.hosts, g.webview.hosts)) return 'webview.hosts';
    if (d.webview.input && !g.webview.input) return 'webview.input';
    if (!listed(d.webview.media, g.webview.media)) return 'webview.media';
    if (d.webview.runtimeOrigin && !g.webview.runtimeOrigin)
      return 'webview.runtimeOrigin';
  }
  for (const key of FLAGS) if (d.flags[key] && !g.flags[key]) return key;
  if (d.openUrl) {
    if (!g.openUrl) return 'openUrl';
    if (!some(d.openUrl, g.openUrl)) return 'openUrl.schemes';
  }
  if (!listed(d.process.execute, g.process.execute)) return 'process.execute';
  if (d.process.exit && !g.process.exit) return 'process.exit';
  if (!listed(d.process.env, g.process.env)) return 'process.env';
  if (!listed(d.fs.read, g.fs.read)) return 'fs.read';
  if (!listed(d.fs.write, g.fs.write)) return 'fs.write';
  if (!hostFunctions(d.host, g.host)) return 'host';
  return null;
}

/**
 * The first thing `declared` allows that `grant` does not, as a path
 * (`openUrl.schemes`, `windows.max`), or `null` when `grant` covers all of
 * it. A declaration NSH 0.7.0 would not read whole (an unknown capability
 * or key, a value of another type, no object) is refused at that path,
 * though NSH would drop what it cannot read: the check does not depend on
 * the runtime's version. A grant that is not readable covers nothing.
 */
export function grantExcess(declared: Json, grant: Json): string | null {
  let d: Grant;
  try {
    d = readGrant(declared);
  } catch (error) {
    if (error instanceof Refused) return error.path;
    throw error;
  }
  let g: Grant;
  try {
    g = readGrant(grant);
  } catch (error) {
    if (error instanceof Refused) return 'capabilities';
    throw error;
  }
  return excess(d, g);
}

/** Whether two grants allow exactly the same, whatever their spelling. */
export function sameGrant(a: Json, b: Json): boolean {
  return grantExcess(a, b) === null && grantExcess(b, a) === null;
}
