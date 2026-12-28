/**
 * Build the platform UI for browsers (`docs/web-ui.md`): the same sources as
 * the native package, with the page host of `clients/web`, packaged by
 * `nsh package --target web`.
 *
 * `<out>/index.html` is the page, for every address the platform UI shows;
 * `<out>/files/` is what it loads, from `/api/platform-ui/`
 * (`src/server/web-ui.ts`), each file named by its content.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { buildWebHost } from '../clients/web/scripts/build.ts';
import type { EarlyFiles } from '../clients/web/src/early-files.ts';
import { loadingMarkup } from '../clients/web/src/loading-page.ts';
import { FIRST_SCREENS } from '../packages/hatch-platform-ui/app/core/first-screens.ts';
import {
  PLATFORM_UI_NAME,
  PLATFORM_UI_NSH_APP_ID,
} from '../packages/hatch-platform-ui/scripts/identity.ts';
import { preparePlatformUi } from '../packages/hatch-platform-ui/scripts/prepare.ts';
import en from '../src/i18n/en.json' with { type: 'json' };
import zhCN from '../src/i18n/zh-CN.json' with { type: 'json' };
import {
  copySources,
  nsh,
  productVersion,
  repo,
} from './platform-ui-sources.ts';

const FILES_URL = '/api/platform-ui/';
/** `--asset-url` takes only a whole address, and the instance's is not known
 * here: this one stands in for it in the page. */
const PLACEHOLDER = 'https://platform-ui.invalid/';

/** `text` with `from` replaced where it stands once; an NSH release that
 * writes its page differently fails the build. */
function replaceOnce(text: string, from: string, to: string): string {
  if (text.split(from).length !== 2)
    throw new Error(`nsh packaged another page than expected: ${from}`);
  return text.replace(from, () => to);
}

async function bundle(
  entry: string,
  define: Record<string, unknown>,
): Promise<string> {
  const result = await build({
    entryPoints: [path.join(repo, 'clients/web/src', entry)],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome120', 'firefox128', 'safari17'],
    minify: true,
    write: false,
    define: Object.fromEntries(
      Object.entries(define).map(([name, value]) => [
        name,
        JSON.stringify(value),
      ]),
    ),
    logLevel: 'warning',
  });
  return result.outputFiles[0].text;
}

/** `text` as a tag of the page itself: the server's policy names its hash
 * (`src/server/web-ui.ts`). */
function inline(tag: 'script' | 'style', text: string): string {
  if (text.includes(`</${tag}`)) throw new Error(`A ${tag} ends itself.`);
  // An address in a style's own file is relative to that file, not the page.
  if (tag === 'style' && /url\(|@import/i.test(text))
    throw new Error('A style of the page loads something else.');
  return `<${tag}>${text}</${tag}>`;
}

const read = (files: string, name: string) =>
  fs.readFileSync(path.join(files, name), 'utf8');

const without = (files: string, name: string) => {
  for (const copy of ['', '.br', '.gz'])
    fs.rmSync(path.join(files, name + copy), { force: true });
};

/** What `nsh` tells its page's start script. */
type NshApp = {
  chunks: Record<string, string>;
  chunkSides?: Record<string, string[]>;
  code: string;
  entryChunks?: string[];
  host?: string;
  runtime: string;
  sides?: Record<string, { url: string; needs: string[] }>;
};

function appOf(page: string): NshApp {
  const json =
    /<script type="application\/json" id="nsh-app">([^]*?)<\/script>/.exec(
      page,
    )?.[1];
  if (!json) throw new Error('nsh packaged a page that names no app.');
  return JSON.parse(json) as NshApp;
}

const nameOf = (url: string) => url.slice(FILES_URL.length);

/** `start` and every file its code loads with it: by an `import` of its own
 * or, as NSH's runtime does, by the address of a script it adds. */
function reachOf(files: string, start: string[]): Set<string> {
  const reached = new Set(start);
  for (const name of reached) {
    if (!name.endsWith('.js')) continue;
    for (const [, from, added] of read(files, name).matchAll(
      /\b(?:from|import)\s*["'`](\.[^"'`]+)["'`]|\.src=new URL\(["'`](\.[^"'`]+)["'`],import\.meta\.url\)/g,
    ))
      reached.add(path.posix.join(path.posix.dirname(name), from ?? added));
  }
  return reached;
}

/** The files the page asks for before NSH names them (`early-files.ts`). */
function earlyFiles(files: string, page: string): EarlyFiles {
  const app = appOf(page);
  const code = nameOf(app.code);
  const engine = (
    JSON.parse(
      /<script type="application\/json" id="nsh-fetch">([^]*?)<\/script>/.exec(
        page,
      )?.[1] ?? '[]',
    ) as string[]
  ).map(nameOf);
  if (!engine.includes(code) || !engine.some((name) => name.endsWith('.wasm')))
    throw new Error('nsh packaged a page that asks for no engine.');
  const browser = /import\(["'`]\.\/([^"'`]+\/runtime\.js)["'`]\)/.exec(
    read(files, nameOf(app.runtime)),
  )?.[1];
  if (!browser || !app.host)
    throw new Error("nsh's runtime does not load as it did.");
  const every = reachOf(files, [code, browser, nameOf(app.host)]);
  if (![...every].some((name) => name.endsWith('/realm.js')))
    throw new Error("nsh's runtime does not start the UI as it did.");

  const chunkOf = new Map(
    Object.entries(app.chunks).map(([id, url]) => [nameOf(url), id]),
  );
  /** With the parts of the engine NSH loads before a chunk runs. */
  const withParts = (reached: Set<string>): Set<string> => {
    const parts = new Set(
      [...reached].flatMap(
        (name) => app.chunkSides?.[chunkOf.get(name)!] ?? [],
      ),
    );
    for (const part of parts) {
      reached.add(nameOf(app.sides![part].url));
      for (const needed of app.sides![part].needs) parts.add(needed);
    }
    return reached;
  };
  // `Apps:lazy(()=>__nsh_import(`Apps2.js`,…`: the screens of `lazyScreens`.
  const chunkOfScreen = new Map(
    [
      ...read(files, code).matchAll(
        /(\w+):[\w$]+\(\(\)=>__nsh_import\([`"']([^`"']+)[`"']/g,
      ),
    ].map(([, screen, id]) => [screen, id]),
  );

  const all: string[] = [];
  const places = (names: Iterable<string>, but: Iterable<string> = []) => {
    const known = new Set(but);
    return [...names]
      .filter((name) => !known.has(name))
      .map((name) => {
        if (!fs.existsSync(path.join(files, name)))
          throw new Error(`nsh packaged no ${name}.`);
        const place = all.indexOf(name);
        return place < 0 ? all.push(name) - 1 : place;
      });
  };
  const early = {
    engine: places(engine),
    every: places(every, engine),
    screens: Object.fromEntries(
      FIRST_SCREENS.map((screen) => {
        const id = chunkOfScreen.get(screen);
        if (!id) throw new Error(`nsh packaged no file for ${screen}.`);
        return [
          screen,
          places(withParts(reachOf(files, [nameOf(app.chunks[id])])), [
            ...engine,
            ...every,
          ]),
        ];
      }),
    ),
    files: all.map((name) => FILES_URL + name),
  };
  return {
    build: createHash('sha256').update(all.join()).digest('hex').slice(0, 10),
    ...early,
  };
}

/** The page is drawn before anything it loads is there, so that it says what
 * is wrong when nothing comes. */
async function pageOf(files: string, css: string): Promise<string> {
  let page = fs
    .readFileSync(path.join(files, 'index.html'), 'utf8')
    .replaceAll(PLACEHOLDER, FILES_URL);
  const boot = await bundle('boot.ts', {
    __EARLY_FILES__: earlyFiles(files, page),
  });
  const viewport = /<meta name="viewport" content="[^"]*">/.exec(page)?.[0];
  if (!viewport) throw new Error('nsh packaged a page without a viewport.');
  // Text can be enlarged, as in the React UI.
  page = replaceOnce(
    page,
    viewport,
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
  );
  const manifest = /<link rel="manifest" href="[^"]*">/.exec(page)?.[0];
  if (!manifest) throw new Error('nsh packaged a page without a manifest.');
  page = replaceOnce(
    page,
    manifest,
    `<link rel="icon" type="image/x-icon" sizes="16x16 24x24 32x32 48x48 64x64" href="/favicon.ico?v=20260828">
<link rel="manifest" href="/manifest.json">
${inline('script', boot)}`,
  );
  const styles = /<link rel="stylesheet" href="([^"]*)">/.exec(page);
  if (!styles) throw new Error('nsh packaged a page without its styles.');
  const nshCss = nameOf(styles[1]);
  page = replaceOnce(
    page,
    styles[0],
    `${inline('style', read(files, nshCss))}\n${inline('style', css)}`,
  );
  without(files, nshCss);
  // The page's own script asks for what this one would, and hands the answers
  // to NSH's start script under the same name.
  const prefetch =
    /<script type="application\/json" id="nsh-fetch">[^]*?<\/script>\s*<script src="([^"]*\/nsh-prefetch\.[^"]*)"><\/script>\n?/.exec(
      page,
    );
  const start = /<script type="module" src="([^"]*)">/.exec(page)?.[1];
  const starts = start ? read(files, nameOf(start)) : '';
  if (
    !prefetch ||
    ![
      'typeof fetches === "undefined"',
      // What the page follows (`loading-page.ts`).
      'status.className = "failed"',
      'status.hidden = true',
      'could not start',
    ].every((part) => starts.includes(part))
  )
    throw new Error('nsh packaged a page that starts in another way.');
  page = replaceOnce(page, prefetch[0], '');
  without(files, nameOf(prefetch[1]));
  const words = (key: keyof typeof en) => ({
    en: en[key],
    'zh-CN': zhCN[key as keyof typeof zhCN],
  });
  return replaceOnce(
    page,
    '<noscript>',
    `${loadingMarkup({
      slow: words('system.loading.slow'),
      stalled: words('system.loading.stalled'),
      failed: words('system.loading.failed'),
      stuck: words('system.loading.stuck'),
      again: words('common.tryAgain'),
      classic: words('system.classicUi'),
    })}\n<noscript>`,
  );
}

/** The part of NSH's engine that draws Markdown: a third of the whole, so
 * only a chat, a notification, an announcement, or the API or a document of
 * an App may load it. */
const MARKDOWN_PART = 'nsh_part_text_view';
/** What must open without it. */
const LIGHT_SCREENS = ['Agent', 'AppPart', 'Apps', 'Desk', 'Me', 'QuickChat'];

/** Fails when the page has no host, or when one import has brought the
 * Markdown part into the first download, or into that of a screen that shows
 * none. */
function checkPage(files: string, page: string): void {
  const app = appOf(page);
  if (!app.host) throw new Error('nsh packaged the page without its host.');
  const { chunks } = app;
  const withMarkdown = (start: string[]): boolean => {
    const reached = reachOf(
      files,
      start.map((id) => {
        if (!chunks[id]) throw new Error(`nsh packaged no chunk ${id}.`);
        return nameOf(chunks[id]);
      }),
    );
    return Object.keys(chunks).some(
      (id) =>
        reached.has(nameOf(chunks[id])) &&
        app.chunkSides?.[id]?.includes(MARKDOWN_PART),
    );
  };
  if (!app.sides?.[MARKDOWN_PART] || withMarkdown(app.entryChunks ?? []))
    throw new Error(
      'The first download of the web UI holds the Markdown part of the engine: a module `Root` imports uses it (app/screens/screens.ts).',
    );
  for (const screen of LIGHT_SCREENS) {
    // One whose name another file has but for its case (`apps.js`) gets a
    // number: `Apps2.js`.
    const named = Object.keys(chunks).filter(
      (name) => name.replace(/\d*\.js$/, '') === screen,
    );
    if (named.length !== 1)
      throw new Error(`nsh packaged ${named.length} chunks for ${screen}.`);
    if (withMarkdown(named))
      throw new Error(`${screen} loads the Markdown part of the engine.`);
  }
}

export async function buildPlatformUiWeb(
  out: string,
): Promise<{ files: number }> {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hatch-platform-ui-web-'));
  try {
    const root = path.join(work, 'root');
    fs.mkdirSync(root);
    copySources(root);
    preparePlatformUi(root);
    await buildWebHost(path.join(root, 'web-host.js'));
    const config = path.join(root, 'nsh.json');
    fs.writeFileSync(
      config,
      JSON.stringify({
        ...(JSON.parse(fs.readFileSync(config, 'utf8')) as object),
        // `web` goes with the entry the file names.
        entry: 'app/web.tsx',
        web: { host: './web-host.js', base: '/', history: true },
      }),
    );
    nsh(
      [
        'package',
        '--target',
        'web',
        '--name',
        PLATFORM_UI_NAME,
        '--id',
        PLATFORM_UI_NSH_APP_ID,
        '--app-version',
        productVersion(),
        '--build',
        '1',
        '--asset-url',
        PLACEHOLDER,
        '--out',
        path.join(work, 'site'),
        path.join(root, 'app/web.tsx'),
      ],
      root,
      path.join(work, 'cache'),
    );
    const files = path.join(work, 'site', PLATFORM_UI_NAME);
    const page = await pageOf(
      files,
      fs.readFileSync(path.join(repo, 'clients/web/src/page.css'), 'utf8'),
    );
    for (const name of fs.readdirSync(files))
      if (/^(?:index\.html|manifest\.webmanifest)(?:\.|$)/.test(name))
        fs.rmSync(path.join(files, name));

    const names = fs
      .readdirSync(files, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path.relative(files, path.join(entry.parentPath, entry.name)),
      );
    // Browsers keep them for good.
    const unnamed = names.find(
      (name) => !/\.[0-9a-f]{10}(?:[./]|$)/.test(name),
    );
    if (unnamed) throw new Error(`${unnamed} is not named by its content.`);
    for (const [, name] of page.matchAll(/"\/api\/platform-ui\/([^"]+)"/g))
      if (!names.includes(name))
        throw new Error(`The page loads ${name}, which nsh did not package.`);

    checkPage(files, page);

    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    fs.cpSync(files, path.join(out, 'files'), { recursive: true });
    fs.writeFileSync(path.join(out, 'index.html'), page);
    return { files: names.length };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
