import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { glanceIconFiles } from '../../scripts/generate-glance';
import {
  GLANCE_LIMITS,
  type GlanceNode,
  type GlanceSurface,
  validateGlanceDocument,
} from './glance';

const root = path.resolve(import.meta.dirname, '../..');
const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      path.join(root, 'mobile/native/fixtures/glance', name),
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
