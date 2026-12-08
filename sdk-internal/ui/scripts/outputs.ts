/**
 * Every file the `@hatch/ui` generator owns, with its expected content.
 * `generate.ts` writes them; the sync test compares them with the files on
 * disk, so a token, icon or component change that was not regenerated fails.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCENT_NAMES, buildAppTheme } from '../theme/build.ts';
import { buildTailwindExtension } from '../theme/tailwind.ts';
import { renderTokenModule } from './tokens.ts';
import { buildCatalogueReference } from './catalogue.ts';
import { buildIcons, renderIconModule } from './icons.ts';

export const UI_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
export const REPO_ROOT = path.resolve(UI_ROOT, '../..');

export type GeneratedFile = { path: string; content: string };

/** Formats `content` as Oxfmt formats the file at `filePath`. */
export function formatAs(filePath: string, content: string): string {
  const oxfmt = path.join(REPO_ROOT, 'node_modules/.bin/oxfmt');
  return execFileSync(oxfmt, [`--stdin-filepath=${filePath}`], {
    cwd: REPO_ROOT,
    input: content,
    encoding: 'utf8',
  });
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * The notification card compiler and its catalog, copied from
 * `packages/hatch-platform-api` (the platform's own source, so an App
 * compiles a card exactly as the platform does). `@hatch/ui` ships only its
 * own `src/`, so the files are copied rather than imported; their imports of
 * each other are renamed with them. They import nothing else: a copy that
 * does is refused.
 */
export const CARD_CONTENT_FILES: Readonly<Record<string, string>> = {
  'notification-content': 'catalog.gen',
  'notification-card-markup': 'markup.gen',
  'notification-content-compile': 'compile.gen',
  'notification-content-text': 'text.gen',
  'notification-reply': 'reply.gen',
  'notification-reply-form': 'reply-form.gen',
  'notification-url': 'url.gen',
  'deep-link': 'deep-link.gen',
};

const PLATFORM_API = path.join(REPO_ROOT, 'packages/hatch-platform-api');

type Token = {
  kind: 'word' | 'string' | 'template' | 'pattern' | 'punct';
  text: string;
  start: number;
  end: number;
};

/** Words after which `/` starts a regular expression, not a division. */
const BEFORE_PATTERN = new Set([
  'return',
  'typeof',
  'case',
  'do',
  'else',
  'in',
  'instanceof',
  'new',
  'delete',
  'void',
  'throw',
  'yield',
  'await',
  'of',
]);

/** The tokens of `text` that tell its imports: words, strings, template
 * literals, regular expressions and punctuation, comments left out. */
function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  /** The brace depth at each open `${`: its `}` goes back to the template. */
  const templates: number[] = [];
  let depth = 0;
  const push = (kind: Token['kind'], start: number, end: number) =>
    tokens.push({ kind, text: text.slice(start, end), start, end });
  /** Reads a template literal on from `from` to its end or its next `${`. */
  const template = (start: number, from: number): number => {
    let i = from;
    while (i < text.length && text[i] !== '`') {
      if (text[i] === '\\') i += 1;
      else if (text[i] === '$' && text[i + 1] === '{') {
        push('template', start, i);
        push('punct', i, i + 2);
        templates.push(depth);
        return i + 2;
      }
      i += 1;
    }
    push('template', start, i + 1);
    return i + 1;
  };
  const patternMayStart = () => {
    const last = tokens.at(-1);
    if (!last) return true;
    if (last.kind === 'word') return BEFORE_PATTERN.has(last.text);
    return last.kind === 'punct' && !/^[)\]}]$/.test(last.text);
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (/\s/.test(c)) i += 1;
    else if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      push('string', i, j + 1);
      i = j + 1;
    } else if (c === '`') i = template(i, i + 1);
    else if (c === '}' && templates.at(-1) === depth) {
      templates.pop();
      i = template(i, i + 1);
    } else if (c === '/' && patternMayStart()) {
      let j = i + 1;
      let inClass = false;
      while (j < text.length && (inClass || text[j] !== '/')) {
        if (text[j] === '\\') j += 1;
        else if (text[j] === '[') inClass = true;
        else if (text[j] === ']') inClass = false;
        j += 1;
      }
      j += 1;
      while (/[a-z]/i.test(text[j] ?? '')) j += 1;
      push('pattern', i, j);
      i = j;
    } else if (/[\w$]/.test(c)) {
      let j = i;
      while (j < text.length && /[\w$]/.test(text[j]!)) j += 1;
      push('word', i, j);
      i = j;
    } else {
      if (c === '{') depth += 1;
      if (c === '}') depth -= 1;
      push('punct', i, i + 1);
      i += 1;
    }
  }
  return tokens;
}

/**
 * `text`, the source of `source`, with its imports renamed to the copies
 * named in `files` (source name to copy name). Only a static import or
 * export of `./name` with `name` in `files` passes: any other module, a
 * package, a dynamic `import()` or a `require()` is refused. The copies are
 * our own sources, so the lexer is not hardened against evasion: a regex
 * literal right after `)` reads as division, and an aliased or qualified
 * `require` (`const r = require`, `globalThis.require`) is not caught.
 */
export function renamedImports(
  text: string,
  source: string,
  files: Readonly<Record<string, string>>,
): string {
  const refuse = (specifier: string, how = ''): never => {
    throw new Error(
      `${source}.ts imports ${specifier}${how}, which is not copied`,
    );
  };
  const tokens = tokensOf(text);
  const renames: { start: number; end: number; text: string }[] = [];
  tokens.forEach((token, index) => {
    const before = tokens[index - 1];
    const member = before?.kind === 'punct' && before.text === '.';
    const next = tokens[index + 1];
    if (
      token.kind === 'word' &&
      (token.text === 'import' || token.text === 'require') &&
      !member &&
      next?.text === '('
    )
      refuse(tokens[index + 2]?.text ?? '', ` with ${token.text}()`);
    if (
      token.kind !== 'string' ||
      before?.kind !== 'word' ||
      (before.text !== 'from' && before.text !== 'import') ||
      tokens[index - 2]?.text === '.'
    )
      return;
    const specifier = token.text.slice(1, -1);
    const name = specifier.startsWith('./') ? specifier.slice(2) : null;
    const target = name !== null && Object.hasOwn(files, name) && files[name];
    if (!target) refuse(specifier);
    renames.push({
      start: token.start + 1,
      end: token.end - 1,
      text: `./${target}`,
    });
  });
  let renamed = '';
  let at = 0;
  for (const rename of renames) {
    renamed += text.slice(at, rename.start) + rename.text;
    at = rename.end;
  }
  return renamed + text.slice(at);
}

/**
 * A module of `packages/hatch-platform-api` as a copy named in `files`
 * (source name to copy name), its imports of the other copies renamed. A
 * copy that imports a module `files` leaves out is refused.
 */
export function copiedModule(
  source: string,
  files: Readonly<Record<string, string>> = CARD_CONTENT_FILES,
  generator = 'sdk-internal/ui/scripts/generate.ts',
): string {
  const text = fs.readFileSync(path.join(PLATFORM_API, `${source}.ts`), 'utf8');
  const renamed = renamedImports(text, source, files);
  return `// Generated by ${generator} from\n// packages/hatch-platform-api/${source}.ts; edit that file instead.\n${renamed}`;
}

export function generatedFiles(): GeneratedFile[] {
  const icons = buildIcons();
  const files: GeneratedFile[] = [
    { path: 'src/theme.json', content: json(buildAppTheme()) },
    { path: 'src/tailwind.json', content: json(buildTailwindExtension()) },
    { path: 'src/icons/icons.gen.ts', content: renderIconModule(icons) },
    { path: 'src/core/tokens.gen.ts', content: renderTokenModule() },
    {
      path: 'gallery/web/themes.json',
      content: json(
        Object.fromEntries(
          ACCENT_NAMES.map((accent) => [accent, buildAppTheme({ accent })]),
        ),
      ),
    },
    {
      path: '../../skills/building-apps/references/design-system.md',
      content: buildCatalogueReference(icons),
    },
    ...Object.entries(CARD_CONTENT_FILES).map(([source, target]) => ({
      path: `src/card/content/${target}.ts`,
      content: copiedModule(source),
    })),
    {
      path: 'gallery/app/card-examples.gen.ts',
      content: copiedModule('notification-content-examples'),
    },
  ];
  return files.map((file) => {
    const absolute = path.resolve(UI_ROOT, file.path);
    return { path: absolute, content: formatAs(absolute, file.content) };
  });
}
