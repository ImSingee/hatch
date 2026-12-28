/**
 * Server-only: which of the two web UIs answers a page (`docs/web-ui.md`).
 * The first rule that fits wins:
 *
 * 1. an address that is no page of the signed-in web UI (an endpoint,
 *    `/login`, `/cli`, `/mobile`, an App's own page): as if there were one;
 * 2. a page opened with `?web-ui=react`, `nsh` or `default`: leads to the same
 *    address without it, and keeps or forgets the browser's choice, unless
 *    another site led there;
 * 3. a page only React has: React;
 * 4. the browser's choice;
 * 5. `HATCH_WEB_UI`, or NSH without it.
 *
 * Where the NSH UI is not built, React answers every page.
 */
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { getPlatformEnv } from '~/env';
import { isPlatformPage, nshShows } from '~/web-ui';
import { isWebUi, type WebUi } from '~/web-ui-name';
import { auth } from '~auth/server';
import { homepageState } from './homepage-store';
import { platformUiWebDir } from './platform-ui/build-dir';
import { serveImmutableFile } from './static-file';

const COOKIE = 'hatch_web_ui';
const PARAM = 'web-ui';
const YEAR_SECONDS = 31_536_000;

/** Both UIs' pages: one address has two answers, so none is kept. */
export const PAGE_HEADERS = {
  'cache-control': 'private, no-cache',
  vary: 'cookie, accept-encoding',
};

/** The build's own script and styles in the page, which need no request. */
const ownHashes = (page: string, tag: 'script' | 'style') =>
  [...page.matchAll(new RegExp(`<${tag}>([^]*?)</${tag}>`, 'g'))]
    .map(
      ([, text]) =>
        ` 'sha256-${createHash('sha256').update(text).digest('base64')}'`,
    )
    .join('');

/**
 * The page itself loads nothing from anywhere but the instance, so a picture
 * an answer links to on another site does not show. `'wasm-unsafe-eval'` is
 * NSH's engine. Apps start as frames of the instance's own origin, but may go
 * wherever a link in one leads: the React UI has no policy that stops them.
 */
const contentSecurityPolicy = (page: string) =>
  [
    "default-src 'none'",
    `script-src 'self' 'wasm-unsafe-eval'${ownHashes(page, 'script')}`,
    `style-src 'self'${ownHashes(page, 'style')}`,
    "img-src 'self' blob: data:",
    "font-src 'self' data:",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "frame-src 'self' http: https: blob: data: mailto: tel:",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
  ].join('; ');

/** `Set-Cookie` for the browser's choice; `null` forgets it. */
export function webUiCookie(ui: WebUi | null): string {
  return `${COOKIE}=${ui ?? ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ui ? YEAR_SECONDS : 0}`;
}

function chosenWebUi(request: Request): WebUi {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [name, value] = part.split('=');
    if (name.trim() === COOKIE && isWebUi(value?.trim()))
      return value.trim() as WebUi;
  }
  return getPlatformEnv().webUi;
}

/** Rule 2. */
function switchAnswer(url: URL, keep: boolean): Response | null {
  const choice = url.searchParams.get(PARAM);
  if (choice !== 'default' && !isWebUi(choice)) return null;
  // The rest of the query stays as it was written.
  const rest = url.search
    .slice(1)
    .split('&')
    .filter((pair) => !new URLSearchParams(pair).has(PARAM))
    .join('&');
  return new Response(null, {
    status: 302,
    headers: {
      // One slash: `//host` would lead to another site.
      location: `${url.pathname.replace(/^\/+/, '/')}${rest && `?${rest}`}`,
      ...(keep
        ? { 'set-cookie': webUiCookie(choice === 'default' ? null : choice) }
        : {}),
      'cache-control': 'no-store',
    },
  });
}

/** Whether the address is opened as a page of its own, not asked for as a
 * picture, a frame or data. Browsers do not say over plain HTTP: then it is. */
const isOpened = ({ headers }: Request): boolean =>
  (headers.get('sec-fetch-dest') ?? 'document') === 'document';

/** Whether another site led the user here; not known over plain HTTP. */
const isLedHere = ({ headers }: Request): boolean =>
  headers.get('sec-fetch-site') === 'cross-site';

let missingReported = false;

/** The page `pnpm build:platform-ui` made, or `null` without that build. */
async function readNshPage(): Promise<string | null> {
  const file = path.join(platformUiWebDir(), 'index.html');
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if (!missingReported)
      console.warn(
        `[web-ui] The NSH web UI is not built (pnpm build:platform-ui), so browsers get React's: ${file}`,
        error,
      );
    missingReported = true;
    return null;
  }
}

/** What the page loads before any of its screens, as `nsh package` lists it. */
function firstFiles(page: string): string[] {
  const json =
    /<script type="application\/json" id="nsh-app">([^]*?)<\/script>/;
  const { wasm, code, runtime, host, chunks, entryChunks } = JSON.parse(
    json.exec(page)?.[1] ?? '{}',
  ) as {
    [file in 'wasm' | 'code' | 'runtime' | 'host']?: string;
  } & { chunks?: Record<string, string>; entryChunks?: string[] };
  return [
    wasm,
    code,
    runtime,
    host,
    ...(entryChunks ?? []).map((name) => chunks?.[name]),
  ].filter((file) => file !== undefined);
}

/** When React's page must hand the platform UI's screens over to it, what
 * that one loads first; else `null`. */
export async function nshFilesIfChosen(
  request: Request,
): Promise<string[] | null> {
  if (chosenWebUi(request) !== 'nsh') return null;
  const page = await readNshPage();
  return page === null ? null : firstFiles(page);
}

/** Where `/` leads whoever is signed in: their homepage, read on every entry
 * as React's route does. `null` shows the page, which signs in or starts at
 * the Desk. */
async function homepageOf(request: Request): Promise<string | null> {
  try {
    const session = await auth.api.getSession({
      headers: request.headers,
      // This answer cannot carry the renewed cookie, and a session renewed
      // without it would end in this browser while it is in use.
      query: { disableRefresh: true },
    });
    return session ? (await homepageState(session.user.id)).path : null;
  } catch (error) {
    console.warn('[web-ui] Could not read the homepage:', error);
    return null;
  }
}

/** The answer to a page request that is not React's to give, or `null`. */
export async function answerWebUi(request: Request): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const url = new URL(request.url);
  if (!isPlatformPage(url)) return null;
  const opened = isOpened(request);
  if (opened) {
    // Another site's choice is not kept, nor left in the address, where the
    // user's reload would keep it.
    const switched = switchAnswer(url, !isLedHere(request));
    if (switched) return switched;
  }
  if (!nshShows(url) || chosenWebUi(request) !== 'nsh') return null;
  // In a frame it would be the platform inside the platform.
  if (!opened) return null;
  const page = await readNshPage();
  if (page === null) return null;
  const homepage = url.pathname === '/' ? await homepageOf(request) : null;
  if (homepage !== null)
    return new Response(null, {
      status: 302,
      headers: { location: homepage, 'cache-control': 'no-store' },
    });
  return new Response(page, {
    headers: {
      ...PAGE_HEADERS,
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': contentSecurityPolicy(page),
      'referrer-policy': 'strict-origin',
      'x-content-type-options': 'nosniff',
    },
  });
}

/** One file, or files in a directory; no copy's own name, no hidden file.
 * `nsh` joins two parts' names with `~` where they share one. */
const FILE = /^(?:[\w-][\w.-]*\/)?[\w-][\w.~-]*$/;

/** `/api/platform-ui/<file>`: what the NSH page loads. Every name changes
 * with its content (the build checks it). */
export async function serveWebUiFile(
  name: string,
  acceptEncoding: string | null,
): Promise<Response> {
  if (!FILE.test(name) || /\.(?:br|gz)$/.test(name))
    return new Response('Not found', { status: 404 });
  return serveImmutableFile(
    path.join(platformUiWebDir(), 'files', name),
    acceptEncoding,
  );
}
