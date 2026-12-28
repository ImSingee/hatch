/** The `@hatch/app/glance` components produce the glance format exactly. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  validateGlanceDocument,
  validateGlanceMenuBar,
} from '../../../packages/hatch-platform-api/glance';
import {
  Button,
  Gauge,
  HStack,
  Image,
  Menu,
  MenuDivider,
  MenuItem,
  Spacer,
  Text,
  VStack,
  ZStack,
} from '../../../sdk-internal/app/src/glance';
import {
  Fragment,
  jsx,
} from '../../../sdk-internal/app/src/glance-jsx-runtime';

const shared = (file: string) =>
  JSON.parse(
    readFileSync(path.resolve(import.meta.dirname, '../../..', file), 'utf8'),
  );
const fixture = shared(
  'clients/phone-core/fixtures/glance/widget-every-node.json',
);

describe('@hatch/app/glance components', () => {
  it('render the shared every-node fixture', () => {
    // What `<HStack …>…</HStack>` compiles to, written as the calls.
    const medium = jsx(HStack, {
      spacing: 'md',
      padding: 'lg',
      align: 'center',
      children: [
        jsx(Gauge, {
          bind: 'load',
          min: 0,
          max: 100,
          label: 'CPU',
          color: 'amber',
        }),
        jsx(VStack, {
          spacing: 'xs',
          children: [
            jsx(Text, {
              style: 'headline',
              weight: 'semibold',
              lines: 1,
              children: ['Build ', 'server'],
            }),
            jsx(Text, {
              bind: 'status',
              style: 'footnote',
              color: 'muted',
              lines: 2,
              align: 'start',
              children: 'unknown',
            }),
            jsx(ZStack, {
              align: 'center',
              children: [
                jsx(Image, {
                  icon: 'circle-check',
                  size: 'lg',
                  color: 'green',
                }),
                jsx(Text, {
                  style: 'caption',
                  weight: 'bold',
                  color: 'foreground',
                  children: 'OK',
                }),
              ],
            }),
          ],
        }),
        // A fragment's children join the parent; `false` renders nothing.
        jsx(Fragment, {
          children: [
            jsx(Spacer, { size: 'sm' }),
            false,
            jsx(Button, {
              action: 'server.restart',
              icon: 'refresh',
              color: 'destructive',
              children: 'Restart',
            }),
          ],
        }),
      ],
    });
    const large = jsx(Text, {
      bind: 'missing',
      style: 'largeTitle',
      align: 'center',
      children: 'Fallback text',
    });
    const document = {
      v: 1,
      layouts: { medium, large },
      data: fixture.data,
    };
    expect(JSON.parse(JSON.stringify(document))).toEqual(fixture);
    expect(validateGlanceDocument(document, 'widget').ok).toBe(true);
  });

  it('render the shared menu bar fixture', () => {
    const bar = jsx(HStack, {
      children: [
        jsx(Image, { icon: 'droplet' }),
        jsx(Text, { bind: 'glasses', children: 0 }),
      ],
    });
    const menu = jsx(Menu, {
      children: [
        jsx(MenuItem, { disabled: true, children: [5, ' of ', 8, ' glasses'] }),
        // Nothing for `false`; a fragment's rows join the menu.
        false,
        jsx(Fragment, {
          children: [
            jsx(MenuDivider, {}),
            jsx(MenuItem, {
              icon: 'plus',
              action: 'add-glass',
              children: 'Add a glass',
            }),
          ],
        }),
        jsx(MenuItem, {
          checked: true,
          action: 'toggle-reminders',
          children: 'Remind me',
        }),
        jsx(MenuItem, {
          label: 'History',
          children: [
            jsx(MenuItem, { route: '/week', children: 'This week' }),
            jsx(MenuDivider, {}),
            jsx(MenuItem, { route: '/history', children: 'Everything' }),
          ],
        }),
      ],
    });
    const document = {
      v: 1,
      layouts: { bar, menu },
      data: { glasses: '5' },
      route: '/today',
    };
    expect(JSON.parse(JSON.stringify(document))).toEqual(
      shared('packages/hatch-platform-api/fixtures/menu-bar.json'),
    );
    expect(validateGlanceMenuBar(document).ok).toBe(true);
  });

  it('refuse what the format cannot hold', () => {
    expect(() => jsx(Menu, { children: 'Add a glass' })).toThrow(
      /Only <MenuItem>/,
    );
    expect(() =>
      jsx(MenuItem, { children: [jsx(MenuItem, { children: 'x' })] }),
    ).toThrow(/label/);
    expect(() =>
      jsx(Text, { children: [jsx(Image, { icon: 'bell' })] }),
    ).toThrow(/Only text/);
    expect(() => jsx('div' as never, {})).toThrow(/components/);
  });
});
