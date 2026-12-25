/**
 * Server-only: `/s/<token>`, the page a phone's home screen holds for an App
 * (`src/server/apps/shortcut.ts`), its picture, and what Chrome on Android
 * reads to add it. All answer without a session. It is not part of the Web UI:
 * that one needs a session, and its web manifest would name the icon after
 * Hatch.
 *
 * Opened from its icon, the page goes to the App in Hatch by itself. Opened
 * in a browser tab it says how to add it, because browsers ask before a page
 * opens an app without a press.
 */
import { randomBytes } from 'node:crypto';
import { formatHatchLink } from '../../packages/hatch-platform-api/deep-link';
import { detectLocale, type Locale } from '~/i18n/locale';
import { type PlainTranslationKey, resources } from '~/i18n/resources';
import { inlineJson } from '~lib/inline-script';
import {
  findShortcut,
  publicOrigin,
  readShortcutIcon,
  shortcutIconPath,
} from '~server/apps/shortcut';

const TOKEN_PATH = /^\/s\/([^/]+)(?:\/(icon\.png|manifest\.json))?\/?$/;

/** Every answer: a page that is off or renewed must stop at once. */
const HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
};

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Names the link a page was made with, for one that is shown again. */
const LINK_HEADER = 'x-hatch-link';

/** The browser's first language, as the sign-in page picks it. */
function requestLocale(request: Request): Locale {
  const first = request.headers
    .get('accept-language')
    ?.split(',')[0]
    ?.split(';')[0]
    ?.trim();
  return detectLocale(null, first ? [first] : []);
}

/**
 * Before iOS 26 an icon opens a page like an app only if the page has this.
 * Chrome on Android may read it too, and ask before each jump, so only Apple's
 * systems get it. An iPad says it is a Mac.
 */
const appleHead = (request: Request) =>
  /iPhone|iPad|iPod|Macintosh/.test(request.headers.get('user-agent') ?? '')
    ? '<meta name="apple-mobile-web-app-capable" content="yes">'
    : '';

/**
 * Only Android gets the manifest: Safari reads one too, and with `browser` as
 * its `display` the icon might open in a tab there.
 */
const androidHead = (request: Request, token: string) =>
  /Android/.test(request.headers.get('user-agent') ?? '')
    ? `<link rel="manifest" href="/s/${escapeHtml(token)}/manifest.json">`
    : '';

/** Catalog texts, escaped for HTML. */
function texts(locale: Locale) {
  const catalog = resources[locale].translation;
  return (key: PlainTranslationKey) => escapeHtml(catalog[key]);
}

const STYLE = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1c1c1e;--dim:#6b6b70;--line:#d9d9de;--fill:#1c1c1e;--on:#fff}
@media(prefers-color-scheme:dark){:root{--bg:#141416;--fg:#f2f2f4;--dim:#a0a0a6;--line:#3a3a3f;--fill:#f2f2f4;--on:#141416}}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
main{width:100%;max-width:340px;text-align:center}
img{width:88px;height:88px;border-radius:20px}
h1{margin:16px 0 24px;font-size:22px;line-height:1.3;overflow-wrap:anywhere}
a{display:block;margin-top:12px;padding:12px 16px;border:1px solid var(--line);border-radius:12px;color:inherit;font-weight:600;text-decoration:none}
a+section{margin:24px 0 0}
a.main{background:var(--fill);border-color:var(--fill);color:var(--on)}
section{margin:0 0 24px;padding:16px;border:1px solid var(--line);border-radius:12px;text-align:start}
h2{margin:0 0 4px;font-size:15px}
p{margin:0;color:var(--dim);font-size:14px}
p+p{margin-top:8px}
[hidden],.opening main{display:none}
`;

/**
 * Runs in the page's head, so nothing shows before it decided. It leaves only
 * once the page is there: leaving earlier ends the parsing, and without Hatch
 * the page that stays would be empty. For the picture it waits a second.
 *
 * `navigator.standalone` exists in Safari and is true for a page opened from
 * its icon. On Android the manifest gives the icon an address of its own,
 * marked `?home`, and the page takes the mark out of its tab at once. Chrome
 * looks for a tab with the icon's address before it opens one: it shows an open
 * one and asks before leaving it, and after Android ended Chrome it loads the
 * old one again, where a jump without a press does not count as the icon's.
 *
 * A page that is still there after the jump shows the steps below its buttons.
 *
 * iOS keeps a page opened from an icon in memory and shows it again for the
 * next press, so there it goes to the App each time it is shown. The App may
 * have a new slug by then, or the page be turned off, so it asks first and
 * loads again when what it holds is old. Without an answer it goes by what it
 * holds: a page that failed to load would have no script for the next press.
 */
const SCRIPT = `
const root=document.documentElement;
const apple=typeof navigator.standalone==='boolean';
const android=/Android/.test(navigator.userAgent);
const marked=android&&new URLSearchParams(location.search).has('home');
if(marked)history.replaceState(null,'',location.pathname);
const launched=apple?navigator.standalone:marked;
let timer;
const open=()=>{
  clearTimeout(timer);
  root.classList.add('opening');
  timer=setTimeout(()=>root.classList.remove('opening'),4000);
  location.href=link;
};
const again=()=>{
  root.classList.add('opening');
  fetch(location.href,{signal:AbortSignal.timeout(2000)}).then((now)=>{
    if(now.status===404||now.ok&&now.headers.get('${LINK_HEADER}')!==link)location.reload();
    else open();
  },open);
};
if(launched){
  root.classList.add('opening');
  let left=false;
  const leave=()=>{if(!left){left=true;open();}};
  addEventListener('load',leave);
  document.addEventListener('DOMContentLoaded',()=>setTimeout(leave,1000));
  if(apple)document.addEventListener('visibilitychange',()=>{if(!document.hidden)again();});
}
document.addEventListener('DOMContentLoaded',()=>{
  const phone=android?'android':apple&&navigator.maxTouchPoints>1?'ios':null;
  for(const part of document.querySelectorAll('[data-for]')){
    part.hidden=apple&&launched||phone!==null&&part.dataset.for!==phone;
    if(launched)part.parentNode.append(part);
  }
});
`;

function html(
  locale: Locale,
  head: string,
  body: string,
  csp: string[],
  init: { status: number; headers?: Record<string, string> },
): Response {
  return new Response(
    `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">` +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      `<meta name="robots" content="noindex">${head}</head>` +
      `<body><main>${body}</main></body></html>`,
    {
      status: init.status,
      headers: {
        ...HEADERS,
        ...init.headers,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': [
          "default-src 'none'",
          ...csp,
          "base-uri 'none'",
          "form-action 'none'",
          "frame-ancestors 'none'",
        ].join('; '),
      },
    },
  );
}

/** One answer for a token that never was, was renewed or was turned off. */
function notFoundPage(locale: Locale): Response {
  const t = texts(locale);
  const nonce = randomBytes(16).toString('base64');
  return html(
    locale,
    `<title>${t('shortcutPage.gone.title')}</title>` +
      `<style nonce="${nonce}">${STYLE}</style>`,
    `<h1>${t('shortcutPage.gone.title')}</h1><p>${t('shortcutPage.gone.body')}</p>`,
    [`style-src 'nonce-${nonce}'`],
    { status: 404 },
  );
}

async function page(token: string, request: Request): Promise<Response> {
  const locale = requestLocale(request);
  const app = await findShortcut(token);
  if (!app) return notFoundPage(locale);
  const t = texts(locale);
  const origin = publicOrigin();
  const segments = ['app', app.slug];
  const link = formatHatchLink({ segments }, origin);
  const icon = escapeHtml(origin + shortcutIconPath(app));
  const name = escapeHtml(app.name);
  const nonce = randomBytes(16).toString('base64');
  return html(
    locale,
    `<title>${name}</title>` +
      appleHead(request) +
      androidHead(request, token) +
      `<meta name="apple-mobile-web-app-title" content="${name}">` +
      `<link rel="apple-touch-icon" href="${icon}">` +
      `<link rel="icon" type="image/png" href="${icon}">` +
      `<style nonce="${nonce}">${STYLE}</style>` +
      `<script nonce="${nonce}">const link=${inlineJson(link)};${SCRIPT}</script>`,
    `<img src="${icon}" alt="" width="88" height="88"><h1>${name}</h1>` +
      `<section data-for="ios"><h2>${t('shortcutPage.ios.title')}</h2><p>${t('shortcutPage.ios.steps')}</p></section>` +
      `<section data-for="android"><h2>${t('shortcutPage.android.title')}</h2><p>${t('shortcutPage.android.steps')}</p></section>` +
      `<a class="main" href="${escapeHtml(link)}">${t('shortcutPage.openInHatch')}</a>` +
      `<a href="${escapeHtml(`${origin}/${segments.join('/')}`)}">${t('shortcutPage.openWeb')}</a>`,
    [
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      `img-src ${origin}`,
      "connect-src 'self'",
      "manifest-src 'self'",
    ],
    { status: 200, headers: { [LINK_HEADER]: link } },
  );
}

/**
 * What Chrome on Android saves with the icon. `browser` keeps it a shortcut
 * that opens a tab: Chrome installs any other `display` as a web app, and asks
 * before each jump. Addresses are paths, so they fit the address of the
 * instance the page was opened under.
 */
async function manifest(token: string): Promise<Response> {
  const app = await findShortcut(token);
  if (!app) return new Response('Not found', { status: 404, headers: HEADERS });
  return new Response(
    JSON.stringify({
      name: app.name,
      start_url: `/s/${token}?home`,
      display: 'browser',
      icons: [{ src: shortcutIconPath(app), sizes: 'any', type: 'image/png' }],
    }),
    { headers: { ...HEADERS, 'content-type': 'application/manifest+json' } },
  );
}

async function icon(token: string): Promise<Response> {
  const body = await readShortcutIcon(token);
  if (!body)
    return new Response('Not found', { status: 404, headers: HEADERS });
  return new Response(new Uint8Array(body), {
    headers: {
      ...HEADERS,
      'content-type': 'image/png',
      'content-length': String(body.byteLength),
      // The page may be open under another address of this instance.
      'cross-origin-resource-policy': 'cross-origin',
    },
  });
}

/** `GET /s/<token>`, with `/icon.png` and `/manifest.json` below it. */
export async function handleShortcutRequest({
  request,
}: {
  request: Request;
}): Promise<Response> {
  const match = TOKEN_PATH.exec(new URL(request.url).pathname);
  const token = match?.[1] ?? '';
  if (match?.[2] === 'icon.png') return icon(token);
  if (match?.[2] === 'manifest.json') return manifest(token);
  return page(token, request);
}
