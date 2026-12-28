import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { glanceIconFiles } from '../../scripts/generate-glance';
import {
  GLANCE_LIMITS,
  type GlanceNode,
  type GlanceSurface,
  validateGlanceDocument,
  validateGlanceMenuBar,
} from './glance';

const root = path.resolve(import.meta.dirname, '../..');
const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      path.join(root, 'clients/phone-core/fixtures/glance', name),
      'utf8',
    ),
  );

const paths = (value: unknown, surface: GlanceSurface) => {
  const result = validateGlanceDocument(value, surface);
  return result.ok ? [] : result.issues.map((issue) => issue.path);
};

const text = (value: string): GlanceNode => ({ type: 'text', text: value });

describe('glance documents', () => {
  it('pair each number of the number fixture with its JavaScript text', () => {
    // The interpreters show a bound number as JS `String()` does; this
    // fixture's text nodes hold that text, and their tests compare.
    const document = fixture('widget-number-text.json') as {
      layouts: { small: { children: { text: string; bind: string }[] } };
      data: Record<string, number>;
    };
    const nodes = document.layouts.small.children;
    expect(nodes).toHaveLength(Object.keys(document.data).length);
    for (const node of nodes) {
      expect(String(document.data[node.bind])).toBe(node.text);
    }
  });

  it('accepts the shared fixtures for their surface', () => {
    for (const name of [
      'widget-small.json',
      'widget-every-node.json',
      'widget-number-text.json',
    ]) {
      expect(paths(fixture(name), 'widget')).toEqual([]);
    }
    expect(paths(fixture('activity-delivery.json'), 'live-activity')).toEqual(
      [],
    );
    for (const name of [
      'activity-push-start.json',
      'activity-push-update.json',
      'activity-push-end.json',
    ]) {
      const payload = fixture(name) as { aps: { 'content-state': unknown } };
      expect(paths(payload.aps['content-state'], 'live-activity')).toEqual([]);
    }
  });

  it('refuses what interpreters would skip, naming each place', () => {
    expect(paths(fixture('forward-unknown.json'), 'widget')).toEqual([
      'layouts.small.shadow',
      'layouts.small.children[0].type',
      'layouts.small.children[1].sparkle',
      'layouts.small.children[2].icon',
      'layouts.accessoryCircular',
    ]);
  });

  it('keeps widget and Live Activity families apart', () => {
    const widget = { v: 1, layouts: { lock: text('x') } };
    expect(paths(widget, 'widget')).toEqual(['layouts.lock']);
    expect(
      paths({ v: 1, layouts: { small: text('x') } }, 'live-activity'),
    ).toEqual(['layouts.lock', 'layouts.small']);
  });

  it('enforces depth, node and size limits', () => {
    let deep: GlanceNode = text('leaf');
    for (let i = 0; i < GLANCE_LIMITS.depth; i += 1) {
      deep = { type: 'stack', axis: 'v', children: [deep] };
    }
    expect(paths({ v: 1, layouts: { small: deep } }, 'widget')).toContain(
      `layouts.small${'.children[0]'.repeat(GLANCE_LIMITS.depth)}`,
    );

    const wide: GlanceNode = {
      type: 'stack',
      axis: 'v',
      children: Array.from({ length: GLANCE_LIMITS.nodesPerLayout }, () =>
        text('x'),
      ),
    };
    expect(paths({ v: 1, layouts: { small: wide } }, 'widget')).toEqual([
      'layouts.small',
    ]);

    const big = {
      v: 1,
      layouts: { small: text('x') },
      data: Object.fromEntries(
        Array.from({ length: GLANCE_LIMITS.dataKeys }, (_, i) => [
          `k${i}`,
          'y'.repeat(GLANCE_LIMITS.textLength),
        ]),
      ),
    };
    expect(paths(big, 'live-activity')).toEqual([
      'layouts.lock',
      'layouts.small',
    ]);
    expect(paths(big, 'widget')).toEqual([]);
    const larger = {
      ...big,
      layouts: {
        small: { type: 'stack', axis: 'v', children: [text('x'.repeat(200))] },
        medium: {
          type: 'stack',
          axis: 'v',
          children: Array(60).fill(text('m'.repeat(200))),
        },
      },
    };
    expect(paths(larger, 'widget')).toEqual(['$']);
  });

  it('checks binds, actions and values', () => {
    const layout: GlanceNode = {
      type: 'stack',
      axis: 'h',
      children: [
        { type: 'text', bind: '9lives' } as GlanceNode,
        { type: 'progress', value: 1.5 },
        { type: 'gauge', value: 3, min: 5, max: 5 },
        { type: 'button', label: 'Go', action: 'Go Now' },
        { type: 'spacer' },
      ],
    };
    expect(
      paths({ v: 1, layouts: { small: layout }, data: { ok: {} } }, 'widget'),
    ).toEqual([
      'layouts.small.children[0].bind',
      'layouts.small.children[1].value',
      'layouts.small.children[2].max',
      'layouts.small.children[3].action',
      'data.ok',
    ]);
  });

  it('refuses what PostgreSQL cannot store and spans that overflow', () => {
    const emoji = '😀';
    const layout = (node: GlanceNode) => ({ v: 1, layouts: { small: node } });
    // A whole emoji is fine; one cut in half, or U+0000, is not.
    expect(paths(layout(text(`ok ${emoji}`)), 'widget')).toEqual([]);
    expect(paths(layout(text(`cut ${emoji.slice(0, 1)}`)), 'widget')).toEqual([
      'layouts.small.text',
    ]);
    expect(
      paths({ ...layout(text('x')), data: { note: 'a\u0000b' } }, 'widget'),
    ).toEqual(['data.note']);
    expect(
      paths(
        layout({ type: 'gauge', value: 0, min: -1e308, max: 1e308 }),
        'widget',
      ),
    ).toEqual(['layouts.small.max']);
    expect(
      paths(layout({ type: 'gauge', value: 50, min: 0, max: 100 }), 'widget'),
    ).toEqual([]);
    // A value nested past any stack, under the request size limit, is
    // refused by its shape, not walked.
    const deep = JSON.parse(`${'['.repeat(30_000)}${']'.repeat(30_000)}`);
    expect(
      paths({ ...layout(text('x')), data: { x: deep } }, 'widget'),
    ).toEqual(['data.x']);
  });
});

describe('menu bar documents', () => {
  const refused = (layouts: unknown, extra: object = {}) => {
    const result = validateGlanceMenuBar({ v: 1, layouts, ...extra });
    return result.ok ? [] : result.issues.map((issue) => issue.path);
  };
  const bar = { type: 'image', icon: 'droplet' };
  const item = (extra: object = {}) => ({
    type: 'menu-item',
    label: 'Add',
    ...extra,
  });
  const menu = (...children: unknown[]) => ({ type: 'menu', children });

  it('accepts the shared fixture, and an item without a menu', () => {
    expect(
      validateGlanceMenuBar(
        fixture(
          '../../../../packages/hatch-platform-api/fixtures/menu-bar.json',
        ),
      ),
    ).toMatchObject({
      ok: true,
    });
    expect(refused({ bar })).toEqual([]);
    expect(refused({ bar: { type: 'text', bind: 'count' } })).toEqual([]);
  });

  it('takes an icon, a text or both for the bar, and no style', () => {
    const words = { type: 'text', text: '5' };
    const row = (...children: unknown[]) => ({
      type: 'stack',
      axis: 'h',
      children,
    });
    expect(refused({ menu: menu(item()) })).toEqual(['layouts.bar']);
    for (const wrong of [
      null,
      { type: 'gauge', value: 1 },
      row(words, bar),
      row(bar, words, words),
      { ...row(bar, words), axis: 'v' },
    ])
      expect(refused({ bar: wrong })).toEqual(['layouts.bar']);
    expect(refused({ bar: { ...words, color: 'red' } })).toEqual([
      'layouts.bar.color',
    ]);
    expect(
      refused({
        bar: { ...row({ ...bar, size: 'lg' }, words), spacing: 'sm' },
      }),
    ).toEqual(['layouts.bar.spacing', 'layouts.bar.children[0].size']);
  });

  it('gives a menu item one thing to do and a submenu one level', () => {
    const at = 'layouts.menu.children';
    expect(
      refused({
        bar,
        menu: menu(
          item({ action: 'add', route: '/add' }),
          item({ children: [item({ children: [item()] })] }),
          item({ children: [] }),
          item({ label: '', action: 'Not an id' }),
          item({ route: 'week', checked: 'yes' }),
          { type: 'menu-divider', label: 'x' },
          { type: 'button', label: 'Add', action: 'add' },
        ),
      }),
    ).toEqual([
      `${at}[0]`,
      `${at}[1].children[0].children`,
      `${at}[2].children`,
      `${at}[3].label`,
      `${at}[3].action`,
      `${at}[4].checked`,
      `${at}[4].route`,
      `${at}[5].label`,
      `${at}[6].type`,
    ]);
  });

  it('counts dividers and submenus against the rows, and checks the rest', () => {
    const rows = (count: number) => Array.from({ length: count }, () => item());
    const nested = item({ children: rows(20) });
    const divider = { type: 'menu-divider' };
    expect(refused({ bar, menu: menu(nested, divider, ...rows(28)) })).toEqual(
      [],
    );
    expect(refused({ bar, menu: menu(nested, divider, ...rows(29)) })).toEqual([
      'layouts.menu',
    ]);
    expect(
      refused({ bar, small: bar }, { route: 'week', data: { '1': true } }),
    ).toEqual(['layouts.small', 'data.1', 'route']);
    expect(refused({ bar, menu: menu(item({ label: 'cut \ud83d' })) })).toEqual(
      ['layouts.menu.children[0].label'],
    );
    // A row may show what a user wrote, such as a task's title.
    const long = (length: number) =>
      refused({
        bar,
        menu: menu(
          item({
            label: 'x'.repeat(length),
            children: [item({ label: 'x'.repeat(length) })],
          }),
        ),
      });
    expect(long(200)).toEqual([]);
    expect(long(201)).toEqual([
      'layouts.menu.children[0].label',
      'layouts.menu.children[0].children[0].label',
    ]);
  });

  it('keeps the menu’s nodes out of widgets', () => {
    expect(paths({ v: 1, layouts: { small: menu(item()) } }, 'widget')).toEqual(
      ['layouts.small.type'],
    );
  });
});

describe('the interpreters’ generated glance assets', () => {
  it('match the icon catalog and the built-in themes', () => {
    for (const [file, contents] of Object.entries(glanceIconFiles())) {
      expect(
        readFileSync(path.join(root, file), 'utf8'),
        `${file} is stale: run pnpm glance:generate`,
      ).toBe(contents);
    }
  });
});
