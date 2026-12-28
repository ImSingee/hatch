/**
 * Rules checked with NSH itself: the catalogue's types reject `class` and
 * `style`, forms keep drafts through the App's storage, tabs keep a selection
 * while their items change, list pages open any item, follow their items,
 * keep the detail and survive resizes, tiles take their grid places, cards keep
 * their content as their title changes, page dots their page (kept in view
 * among more than fit), toast actions run and toasts show over what is on top, the library follows
 * the shell's theme and the App's words for its own, sections and stack
 * pages keep the shell's route and
 * title, links open outside where the shell does that, notification cards draw what the platform compiles on every look
 * and take answers, an App shows in the device's language, Android's back
 * closes a list page's detail, only the App closes a locked dialog, a long button label ends in its button, labels
 * and buttons hold the largest text, a stack's pages keep clear of the insets,
 * composers send only outside a composition, list rows share their width
 * between title and value, swipe, open menus and page, a page that does not
 * scroll fills its pane, and the gallery builds for release with every class
 * resolved.
 * Skipped where `nsh` is not installed (not on `PATH`, `~/.local/bin` or
 * `~/.nsh/bin`), except in CI, which installs the pinned release; set
 * `NSH_BIN` (or the platform's `HATCH_NSH_BIN`) to use another binary.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { prepareAppRoot } from '../gallery/prepare.ts';
import { writeCardCases } from './card-cases.ts';

/** `NSH_BIN`, else `nsh` on `PATH` (an empty entry is the current
 * directory), else the install script's places. Absolute, because the tests
 * run it from each fixture's directory. */
const configured = process.env.NSH_BIN || process.env.HATCH_NSH_BIN;
const nsh = configured
  ? path.resolve(configured)
  : [
      ...(process.env.PATH ?? '')
        .split(path.delimiter)
        .map((directory) => path.resolve(directory || '.', 'nsh')),
      path.join(os.homedir(), '.local/bin/nsh'),
      path.join(os.homedir(), '.nsh/bin/nsh'),
    ].find((candidate) => {
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return fs.statSync(candidate).isFile();
      } catch {
        return false;
      }
    });

const UI = path.resolve(import.meta.dirname, '..');

/** Runs `nsh`: `ok` and its output when it succeeds, else `exit <status>`
 * and its output, so a failure shows what NSH said. */
function run(args: string[], cwd: string): string {
  const result = spawnSync(nsh as string, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 240_000,
  });
  const output = `${result.stdout}\n${result.stderr}`;
  return result.status === 0
    ? `ok\n${output}`
    : `exit ${result.status}\n${output}`;
}

/** Copies a fixture App into a temporary App root laid out like the
 * platform's. */
function fixture(name: string, options: { widgets?: boolean } = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `hatch-ui-${name}-`));
  fs.cpSync(path.join(UI, 'test/fixtures', name), root, { recursive: true });
  prepareAppRoot(root, { id: `dev.hatch.test.${name}`, name, ...options });
  return root;
}

// CI installs the pinned release: a missing one there is a failure.
if (!nsh && process.env.CI)
  throw new Error('nsh is not installed; CI must install the pinned NSH.');

describe.skipIf(!nsh)('with NSH', () => {
  it('rejects class and style on every component', () => {
    expect(run(['check', 'app/main.tsx'], fixture('rules'))).toMatch(/^ok\n/);
  }, 240_000);

  it('keeps form drafts in the App storage', () => {
    expect(run(['test', 'app/draft.test.tsx'], fixture('draft'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('keeps a tab selected while the items change', () => {
    expect(run(['test', 'app/tabs.test.tsx'], fixture('tabs'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('opens list items, follows their changes, keeps them across resizes and names clear buttons', () => {
    expect(run(['test', 'app/patterns.test.tsx'], fixture('patterns'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('shares a row between a title and a value, on every look', () => {
    expect(run(['test', 'app/rows.test.tsx'], fixture('rows'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('places tiles on their grid, keeps card content, shows the page among pages and fits icon tiles', () => {
    expect(run(['test', 'app/tiles.test.tsx'], fixture('tiles'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it("shows the App's words for the library's own, as they change", () => {
    expect(run(['test', 'app/labels.test.tsx'], fixture('labels'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('keeps a list page detail while its record is replaced', () => {
    expect(run(['test', 'app/records.test.tsx'], fixture('records'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('lays the date picker sheet across a phone, clear of its sides', () => {
    expect(
      run(['test', 'app/datepicker.test.tsx'], fixture('datepicker')),
    ).toMatch(/^ok\n[\s\S]*\b[1-9]\d* passed/);
  }, 240_000);

  it("gives a menu's sheet the window's sides, and its popup none", () => {
    expect(run(['test', 'app/menu.test.tsx'], fixture('menu'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('finds a place by its name with the keyboard, on every look', () => {
    expect(run(['test', 'app/search.test.tsx'], fixture('search'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it("shows an App in the language of the device's tag, whatever script it names", () => {
    expect(run(['test', 'app/language.test.tsx'], fixture('language'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it("closes a list page's detail on Android's back", () => {
    expect(run(['test', 'app/back.test.tsx'], fixture('back'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('lets only the App close a locked dialog or sheet, whatever the look', () => {
    expect(run(['test', 'app/dialog.test.tsx'], fixture('dialog'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('ends a long button label inside its button', () => {
    expect(run(['test', 'app/buttons.test.tsx'], fixture('buttons'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('keeps labels in their tabs and buttons at the largest text size', () => {
    expect(
      run(['test', 'app/large-text.test.tsx'], fixture('large-text')),
    ).toMatch(/^ok\n[\s\S]*\b[1-9]\d* passed/);
  }, 240_000);

  it("keeps a stack's pages clear of the insets where the stack is", () => {
    expect(run(['test', 'app/insets.test.tsx'], fixture('insets'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it("leaves the keyboard room in a page that fills, on iOS not under a host's view", () => {
    expect(run(['test', 'app/keyboard.test.tsx'], fixture('insets'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('runs toast actions, never disabled ones', () => {
    expect(run(['test', 'app/toast.test.tsx'], fixture('toast'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('shows toasts over the dialog or sheet on top, clear of its actions', () => {
    expect(run(['test', 'app/over.test.tsx'], fixture('toast'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('follows the shell theme, over the built-in one', () => {
    expect(run(['test', 'app/theme.test.tsx'], fixture('theme'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('takes the look of the platform NSH or the web shell names', () => {
    expect(run(['test', 'app/platform.test.tsx'], fixture('platform'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('keeps the route and title in the shell for sections and stack pages', () => {
    expect(run(['test', 'app/route.test.tsx'], fixture('route'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('opens web, mail and phone links where the shell does', () => {
    expect(run(['test', 'app/links.test.tsx'], fixture('links'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('renders the surface a host asks for and runs the widget hooks', () => {
    const root = fixture('widget', { widgets: true });
    expect(run(['check', 'app/__hatch_entry.tsx'], root)).toMatch(/^ok\n/);
    const output = run(['test', 'app/widget.test.tsx'], root);
    expect(output).toMatch(/^ok\n[\s\S]*\b[1-9]\d* passed/);
    // The generated entry renders after NSH took in the theme's tokens.
    expect(output).not.toMatch(/unknown class/);
  }, 240_000);

  it('draws notification cards as the platform compiles them, on every look', () => {
    const root = fixture('card');
    writeCardCases(path.join(root, 'app'));
    expect(run(['test', 'app/card.test.tsx'], root)).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('sends from the composer only outside a composition, swipes and pages rows, and fills a page that does not scroll', () => {
    expect(run(['test', 'app/chat.test.tsx'], fixture('chat'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('offers mentions after an @, by keys and by touch, and sends their places', () => {
    expect(run(['test', 'app/mentions.test.tsx'], fixture('chat'))).toMatch(
      /^ok\n[\s\S]*\b[1-9]\d* passed/,
    );
  }, 240_000);

  it('builds the gallery for release with every class resolved', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hatch-ui-gallery-'));
    fs.cpSync(path.join(UI, 'gallery/app'), path.join(root, 'app'), {
      recursive: true,
      filter: (source) => !source.includes(`${path.sep}.nsh`),
    });
    prepareAppRoot(root, { id: 'dev.hatch.test.gallery', name: 'Gallery' });
    expect(run(['check', 'app/main.tsx'], root)).toMatch(/^ok\n/);
    const build = run(['build', 'app/main.tsx', '--release'], root);
    expect(build).toMatch(/^ok\n/);
    expect(build).not.toMatch(/unknown class/);
  }, 240_000);
});
