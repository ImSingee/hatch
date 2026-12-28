/**
 * Durable rules of `@hatch/ui` that hold without NSH installed: generated
 * files in sync, the catalogue's prop rules, token-only styling, and a theme
 * that matches the platform and reads well in every accent.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';
import tokens from '../../../packages/hatch-design-tokens/tokens.json' with { type: 'json' };
import { colorRamp as platformColorRamp } from '../../../src/ui/theme/theme';
import {
  CATEGORIES,
  FORBIDDEN_PROPS,
  catalogueEntries,
} from '../scripts/catalogue.ts';
import { UI_ROOT, generatedFiles, renamedImports } from '../scripts/outputs.ts';
import { platformTypeScale, typeScale } from '../theme/tailwind.ts';
import { ACCENT_NAMES, buildAppTheme, colorRamp } from '../theme/build.ts';

const LIB = path.join(UI_ROOT, 'src');

function libraryFiles(directory = LIB): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return libraryFiles(file);
    return /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

/** Source without comments, so prose may name colours and sizes. */
function code(file: string): string {
  return fs
    .readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** Files allowed to hold literal geometry or generated data. */
const EXEMPT = new Set([
  'core/metrics.ts',
  'core/tokens.gen.ts',
  'icons/icons.gen.ts',
]);

const hand = () =>
  libraryFiles().filter((file) => !EXEMPT.has(path.relative(LIB, file)));

function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** Mantine's ramp holds `rgba()` strings, and the token itself as hex. */
function rgbaToHex(rgba: string): string {
  if (rgba.startsWith('#')) return rgba.toUpperCase();
  const [r, g, b] = (rgba.match(/\d+/g) ?? []).map(Number);
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function luminance(hex: string): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = hexToRgb(hex).map(channel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

describe('generated files', () => {
  it('match the tokens, the icon list and the component types', () => {
    // Run node_modules/.bin/tsx sdk-internal/ui/scripts/generate.ts to update.
    const stale = generatedFiles()
      .filter((file) => fs.readFileSync(file.path, 'utf8') !== file.content)
      .map((file) => path.relative(UI_ROOT, file.path));
    expect(stale).toEqual([]);
  });
});

describe('copied platform modules', () => {
  const files = { 'notification-content': 'catalog.gen' };
  it('renames imports of the copies', () => {
    expect(
      renamedImports(
        "import type { A } from './notification-content';\n",
        'x',
        files,
      ),
    ).toBe("import type { A } from './catalog.gen';\n");
  });
  it('refuses an import of a module that is not copied, whatever its name', () => {
    for (const specifier of [
      './notification-content-v2',
      './Notification_Content',
      '../notification-content',
      './notification-content.ts',
    ])
      expect(() =>
        renamedImports(`export * from '${specifier}';\n`, 'x', files),
      ).toThrow(`x.ts imports ${specifier}, which is not copied`);
    expect(() => renamedImports("import './toString';\n", 'x', files)).toThrow(
      'which is not copied',
    );
  });
  it('renames every static form, and reads past comments, strings and patterns', () => {
    expect(
      renamedImports(
        [
          "import a from'./notification-content';",
          'export {',
          '  b,',
          '} from',
          '  "./notification-content";',
          "// from './elsewhere'",
          "/* import './elsewhere'; */",
          'const c = "from \'./elsewhere\'";',
          "const d = /['\"]/g.test(`${\"'\"} from './elsewhere'`);",
          '',
        ].join('\n'),
        'x',
        files,
      ),
    ).toBe(
      [
        "import a from'./catalog.gen';",
        'export {',
        '  b,',
        '} from',
        '  "./catalog.gen";',
        "// from './elsewhere'",
        "/* import './elsewhere'; */",
        'const c = "from \'./elsewhere\'";',
        "const d = /['\"]/g.test(`${\"'\"} from './elsewhere'`);",
        '',
      ].join('\n'),
    );
  });
  it('refuses a package, a dynamic import or a require', () => {
    for (const text of [
      "import { z } from 'zod';\n",
      "const m = import('./notification-content');\n",
      "const m = require('./notification-content');\n",
      'const m = import(`./notification-content`);\n',
    ])
      expect(() => renamedImports(text, 'x', files)).toThrow('x.ts imports');
  });
});

describe('catalogue', () => {
  it('lists exactly the exported components, each in a category', () => {
    const entries = catalogueEntries();
    const listed = CATEGORIES.flatMap((category) => category.names);
    expect([...entries.keys()].sort()).toEqual([...listed].sort());
  });

  it('has no component that takes class or style', () => {
    const offenders = [...catalogueEntries().values()].flatMap((entry) =>
      entry.kind === 'component'
        ? entry.props
            .filter((prop) =>
              (FORBIDDEN_PROPS as readonly string[]).includes(prop.name),
            )
            .map((prop) => `${entry.name}.${prop.name}`)
        : [],
    );
    expect(offenders).toEqual([]);
  });
});

describe('styling uses tokens only', () => {
  const colors = new Set(Object.keys(buildAppTheme().cssVars.light));

  /** `file: match` for every match of `pattern` in the hand-written files. */
  function findings(pattern: RegExp): string[] {
    return hand().flatMap((file) =>
      [...code(file).matchAll(pattern)].map(
        (match) => `${path.relative(LIB, file)}: ${match[0]}`,
      ),
    );
  }

  it('writes no colour literal in the library', () => {
    expect(findings(/#[0-9a-fA-F]{3,8}\b/g)).toEqual([]);
    expect(findings(/\b(?:rgba?|hsla?|oklch)\(/g)).toEqual([]);
  });

  it('writes no literal length in a class or a style', () => {
    // Arbitrary values may name environment insets and percentages only.
    expect(findings(/\[[^\]\s]*\d(?:px|rem|em|pt)\b[^\]\s]*\]/g)).toEqual([]);
    expect(findings(/style=\{\{[^}]*:\s*\d[^}]*\}\}/g)).toEqual([]);
  });

  it('names a theme token in every colour class', () => {
    const typeSizes = new Set([
      ...Object.keys(typeScale),
      ...Object.keys(platformTypeScale),
    ]);
    const nonColour: Record<string, RegExp> = {
      text: /^(start|center|end|left|right|justify|pretty|balance|wrap|nowrap|ellipsis|clip)$/,
      border: /^(t|b|l|r|x|y|\d+|none|solid|dashed|dotted|hidden)(-\d+)?$/,
      outline: /^(\d+|none|solid|dashed|offset-\d+)$/,
      ring: /^(\d+|inset|offset-\d+)$/,
      bg: /^(linear|radial|conic)/,
    };
    const utility =
      /(?:^|\s|["'`:])((?:[a-z-]+:)*)(bg|text|border(?:-[trblxy])?|outline|ring|fill|stroke|from|via|to|placeholder|caret|decoration)-([a-z][a-z0-9-]*?)(?:\/\d+)?(?=$|[\s"'`])/g;
    const unknown = hand().flatMap((file) =>
      [...code(file).matchAll(utility)].flatMap((match) => {
        const prefix = match[2].startsWith('border') ? 'border' : match[2];
        const name = match[3];
        if (prefix === 'text' && typeSizes.has(name)) return [];
        if (nonColour[prefix]?.test(name)) return [];
        if (colors.has(name)) return [];
        return [`${path.relative(LIB, file)}: ${match[0].trim()}`];
      }),
    );
    expect(unknown).toEqual([]);
  });

  it('lets a tap through on every scrolling view while the keyboard is up', () => {
    // NSH's default only closes the keyboard, so a button needs two taps.
    // A view with nothing to press in it says so by not being here.
    const PASSIVE = new Set(['card/parts.tsx']);
    const silent = hand()
      .filter((file) => !PASSIVE.has(path.relative(LIB, file)))
      .flatMap((file) =>
        (code(file).match(/<(?:Scroll|BaseList)\b[\s\S]*?[^=]>/g) ?? [])
          // A list in its parent's viewport does not scroll itself.
          .filter((tag) => !tag.includes('viewport="parent"'))
          .filter((tag) => !tag.includes('keyboardShouldPersistTaps="handled"'))
          .map((tag) => `${path.relative(LIB, file)}: ${tag.slice(0, 40)}`),
      );
    expect(silent).toEqual([]);
  });

  // In a browser, NSH 0.11.0 still takes text in an input that is only disabled.
  it('makes every input that can be disabled read-only then', () => {
    const found = libraryFiles().flatMap((file) =>
      [...code(file).matchAll(/<(?:Number)?Input\b[\s\S]*?\n\s*\/>/g)]
        .map(([input]) => input)
        .filter((input) => /\sdisabled=/.test(input))
        .map((input) => ({
          file: path.relative(LIB, file),
          readonly: /\sreadonly=/.test(input),
        })),
    );
    expect(found.length).toBeGreaterThan(3);
    expect(found.filter((input) => !input.readonly)).toEqual([]);
  });

  it('has a monogram fill for every tile colour', () => {
    const display = fs.readFileSync(
      path.join(LIB, 'display/Display.tsx'),
      'utf8',
    );
    const fills = [...display.matchAll(/'bg-tile-(\d+)'/g)].map((m) =>
      Number(m[1]),
    );
    expect(fills).toEqual(tokens.tiles.map((_, index) => index));
  });
});

describe('theme', () => {
  it('derives the accent ramp as the platform does', () => {
    for (const accent of ACCENT_NAMES) {
      const base = tokens.accents[accent];
      expect(colorRamp(base)).toEqual(platformColorRamp(base).map(rgbaToHex));
    }
  });

  it('gives every accent the same tokens', () => {
    const keys = (accent: (typeof ACCENT_NAMES)[number]) =>
      Object.keys(buildAppTheme({ accent }).cssVars.light).sort();
    for (const accent of ACCENT_NAMES)
      expect(keys(accent)).toEqual(keys('indigo'));
  });

  it('keeps text at 4.5:1 or better in every accent', () => {
    for (const accent of ACCENT_NAMES) {
      const t = buildAppTheme({ accent }).cssVars.light;
      const pairs: [string, string][] = [
        ['primary-foreground', 'primary'],
        ['primary-foreground', 'primary-strong'],
        ['primary-tint-foreground', 'primary-tint'],
        ['primary-tint-foreground', 'primary-tint-hover'],
        ['primary-strong', 'card'],
        ['primary-strong', 'surface-window'],
        ['foreground', 'surface-window'],
        ['muted-foreground', 'card'],
        ['muted-foreground', 'surface-window'],
        ['destructive-foreground', 'danger'],
        ...(
          ['danger', 'warning', 'success', 'info', 'working'] as const
        ).flatMap((tone): [string, string][] => [
          [`${tone}-tint-foreground`, `${tone}-tint`],
          [`${tone}-strong`, 'card'],
        ]),
        ...tokens.tiles.map((_, index): [string, string] => [
          'tile-foreground',
          `tile-${index}`,
        ]),
      ];
      const failing = pairs
        .filter(([text, fill]) => contrast(t[text], t[fill]) < 4.5)
        .map(([text, fill]) => `${accent}: ${text} on ${fill}`);
      expect(failing).toEqual([]);
    }
  });
});

/**
 * The roles that keep a named view a container on iOS. With any other, or
 * none, the view is one element there: a screen reader reads its name and
 * nothing in it. macOS, Windows and Android do not do so.
 */
const CONTAINER_ROLES = new Set([
  'alertdialog',
  'dialog',
  'group',
  'list',
  'listbox',
  'navigation',
  'radiogroup',
  'region',
  'tablist',
  'tabpanel',
  'toolbar',
  'tree',
]);

/** Roles of what is one thing, whatever draws it. */
const ELEMENT_ROLES = new Set(['button', 'image']);

/** A node of the syntax tree, as far as the rule below reads one. */
type Syntax = {
  type: string;
  start: number;
  end: number;
  name: { name: string };
  [key: string]: unknown;
};

/** When a prop is `undefined`: the conditions that lead there, in order. */
function unsetWhen(prop: Syntax | undefined, source: string): string[] {
  const text = (node: Syntax) => source.slice(node.start, node.end);
  const visit = (node: Syntax, when: string): string[] => {
    if (node.type === 'ConditionalExpression') {
      const test = `${when}${text(node.test as Syntax)}`;
      return [
        ...visit(node.consequent as Syntax, `${test} ? `),
        ...visit(node.alternate as Syntax, `${test} : `),
      ];
    }
    return ['undefined', 'null'].includes(text(node)) ? [when] : [];
  };
  const value = prop?.value as Syntax | null | undefined;
  return value?.type === 'JSXExpressionContainer'
    ? visit(value.expression as Syntax, '')
    : [];
}

/** The `<View>`s with a name and content that do not say which they are. */
function undecidedNames(name: string, source: string): string[] {
  const { errors, program } = parseSync(name, source);
  if (errors.length > 0) throw new Error(`${name}: ${errors[0]?.message}`);
  const found: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (typeof value !== 'object' || value === null) return;
    const node = value as Syntax;
    // NSH makes a menu's trigger a button.
    if (node.type === 'JSXAttribute' && node.name.name === 'trigger') return;
    if (
      node.type === 'JSXOpeningElement' &&
      node.name.name === 'View' &&
      node.selfClosing !== true
    ) {
      const props = new Map(
        (node.attributes as Syntax[])
          .filter((prop) => prop.type === 'JSXAttribute')
          .map((prop) => [prop.name.name, prop]),
      );
      const role = props.get('role');
      const roles = [
        ...(role ? source.slice(role.start, role.end) : '').matchAll(
          /["']([a-z]+)["']/g,
        ),
      ].map((match) => match[1] ?? '');
      // It may go without a role only where it goes without a name.
      const unnamed = unsetWhen(props.get('accessibilityLabel'), source);
      const always = unsetWhen(role, source).every((when) =>
        unnamed.some((other) => when.startsWith(other)),
      );
      const decided =
        props.has('accessible') ||
        (roles.length > 0 &&
          always &&
          roles.every(
            (role) => CONTAINER_ROLES.has(role) || ELEMENT_ROLES.has(role),
          ));
      if (props.has('accessibilityLabel') && !decided) {
        const line = source.slice(0, node.start).split('\n').length;
        found.push(`${name}:${line}`);
      }
    }
    Object.values(node).forEach(visit);
  };
  visit(program);
  return found;
}

describe('named containers', () => {
  it('say whether they are a group or one element', () => {
    const app = path.join(UI_ROOT, '../../packages/hatch-platform-ui/app');
    const undecided = [
      ...libraryFiles(),
      ...libraryFiles(path.join(app, 'screens')),
    ]
      .filter((file) => file.endsWith('.tsx'))
      .flatMap((file) =>
        undecidedNames(
          path.relative(UI_ROOT, file),
          fs.readFileSync(file, 'utf8'),
        ),
      );
    expect(undecided).toEqual([]);
  });
  it('are found when they do not', () => {
    const view = (props: string) =>
      undecidedNames('a.tsx', `<View ${props}><Text>a</Text></View>;`);
    expect(view('accessibilityLabel="A"')).toEqual(['a.tsx:1']);
    expect(view('role="table" accessibilityLabel="A"')).toEqual(['a.tsx:1']);
    expect(view('role="group" accessibilityLabel="A"')).toEqual([]);
    expect(view('accessible accessibilityLabel="A"')).toEqual([]);
    const role = "role={on ? 'group' : undefined}";
    expect(view(`${role} accessibilityLabel="A"`)).toEqual(['a.tsx:1']);
    expect(view(`${role} accessibilityLabel={on ? undefined : 'A'}`)).toEqual([
      'a.tsx:1',
    ]);
    expect(view(`${role} accessibilityLabel={on ? 'A' : undefined}`)).toEqual(
      [],
    );
  });
});
