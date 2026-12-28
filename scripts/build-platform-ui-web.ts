/**
 * Build the platform UI for browsers (`docs/web-ui.md`): the same sources as
 * the native package, with the page host of `clients/web`, packaged by
 * `nsh package --target web`.
 *
 * `<out>/index.html` is the page, for every address the platform UI shows;
 * `<out>/files/` is what it loads, from `/api/platform-ui/`
 * (`src/server/web-ui.ts`), each file named by its content.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { buildWebHost } from '../clients/web/scripts/build.ts';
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

async function bundle(entry: string): Promise<string> {
  const result = await build({
    entryPoints: [path.join(repo, 'clients/web/src', entry)],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome120', 'firefox128', 'safari17'],
    minify: true,
    write: false,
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

/** The page is drawn before anything it loads is there, so that a request
 * that never ends does not keep the way back to React from showing. */
function pageOf(files: string, boot: string, css: string): string {
  let page = fs
    .readFileSync(path.join(files, 'index.html'), 'utf8')
    .replaceAll(PLACEHOLDER, FILES_URL);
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
  const nshCss = path.join(files, styles[1].slice(FILES_URL.length));
  page = replaceOnce(
    page,
    styles[0],
    `${inline('style', fs.readFileSync(nshCss, 'utf8'))}\n${inline('style', css)}`,
  );
  for (const copy of ['', '.br', '.gz'])
    fs.rmSync(nshCss + copy, { force: true });
  const prefetch = /<script (?=src="[^"]*\/nsh-prefetch\.)/.exec(page)?.[0];
  if (!prefetch) throw new Error('nsh packaged a page without a prefetch.');
  page = replaceOnce(page, `${prefetch}src=`, `${prefetch}defer src=`);
  return replaceOnce(
    page,
    '<noscript>',
    `<a id="classic" href="?web-ui=react"><span lang="en">${en['system.classicUi']}</span><span lang="zh-CN">${zhCN['system.classicUi']}</span></a>\n<noscript>`,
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
  const json =
    /<script type="application\/json" id="nsh-app">([^]*?)<\/script>/.exec(
      page,
    )?.[1];
  const app = JSON.parse(json ?? '{}') as {
    chunks?: Record<string, string>;
    chunkSides?: Record<string, string[]>;
    entryChunks?: string[];
    host?: string;
    sides?: Record<string, unknown>;
  };
  if (!app.host) throw new Error('nsh packaged the page without its host.');
  const chunks = app.chunks ?? {};
  const byFile = new Map(
    Object.entries(chunks).map(([name, url]) => [path.basename(url), name]),
  );
  const withMarkdown = (start: string[]): boolean => {
    const reached = new Set(start);
    for (const name of reached) {
      if (!chunks[name]) throw new Error(`nsh packaged no chunk ${name}.`);
      const code = fs.readFileSync(
        path.join(files, path.basename(chunks[name])),
        'utf8',
      );
      for (const [, file] of code.matchAll(/(?:from|import)\s*"\.\/([^"/]+)"/g))
        if (byFile.has(file)) reached.add(byFile.get(file)!);
    }
    return [...reached].some((name) =>
      app.chunkSides?.[name]?.includes(MARKDOWN_PART),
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
    const page = pageOf(
      files,
      await bundle('boot.ts'),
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
