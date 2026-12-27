import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import type { DashboardItem } from '~server/dashboards';
import type { MobileWidgetState } from './mobile-widget';
import {
  MobileWidgetFrame,
  unitsFromHash,
  useThemeChange,
} from './mobile-widget';
import { WIDGET_CHANNEL } from './widget-frame';

// Reports the units it is given and refreshes until told to finish.
const WIDGET = `
export function mount(el, context) {
  el.textContent = 'harvest';
  window.addEventListener('message', (event) => {
    if (event.source !== parent) return;
    if (event.data?.[${JSON.stringify(WIDGET_CHANNEL)}] === 'units')
      parent.postMessage({ t: 'units', w: event.data.w, h: event.data.h }, '*');
  });
  context.onRefresh(() => {
    parent.postMessage({ t: 'refresh-started' }, '*');
    return new Promise((resolve) => {
      window.addEventListener('message', (event) => {
        if (event.source === parent && event.data?.t === 'finish') resolve();
      });
    });
  });
}`;

const ITEM: DashboardItem = {
  id: 'p1',
  appId: 'a1',
  appSlug: 'harvest-log',
  appName: 'Harvest log',
  widgetId: 'today',
  name: 'Today',
  url: '/widgets/today.js',
  sortOrder: 0,
  defaultSize: { w: 4, h: 2 },
  supportedSizes: [],
  reservedShortcuts: [],
  runtime: 'web',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

/** What the widget's frame posts to the page, by its `t`. */
function widgetMessages() {
  const seen: { t: string; w?: number; h?: number }[] = [];
  const listener = (event: MessageEvent) => {
    const data = event.data as { t?: unknown } | null;
    if (data && typeof data.t === 'string')
      seen.push(data as { t: string; w?: number; h?: number });
  };
  window.addEventListener('message', listener);
  return { seen, stop: () => window.removeEventListener('message', listener) };
}

function reportedStates() {
  const seen: MobileWidgetState[] = [];
  const listener = (event: Event) =>
    seen.push((event as CustomEvent<MobileWidgetState>).detail);
  window.addEventListener('hatch:widget-state', listener);
  return {
    seen,
    last: () => seen.at(-1),
    stop: () => window.removeEventListener('hatch:widget-state', listener),
  };
}

test('runs one web widget for the web view: its units, refreshes and state go through window events', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(WIDGET, {
          status: 200,
          headers: { 'content-type': 'text/javascript' },
        }),
    ),
  );
  const states = reportedStates();
  const messages = widgetMessages();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await render(
    <MantineProvider>
      <QueryClientProvider client={client}>
        <MobileWidgetFrame item={ITEM} units={{ w: 4, h: 2 }} />
      </QueryClientProvider>
    </MantineProvider>,
  );

  await expect
    .poll(states.last)
    .toEqual({ status: 'ready', refreshable: true, refreshing: false });
  expect(states.seen[0]?.status).toBe('loading');
  await expect
    .poll(() => messages.seen.at(-1))
    .toEqual({ t: 'units', w: 4, h: 2 });
  // A listener that comes later reads it too.
  expect(window.hatchWidgetState).toEqual(states.last());

  // New units reach the running widget; units off the grid do not.
  window.dispatchEvent(
    new CustomEvent('hatch:widget-units', { detail: { w: 0, h: 2 } }),
  );
  window.dispatchEvent(
    new CustomEvent('hatch:widget-units', { detail: { w: 2, h: 3 } }),
  );
  await expect
    .poll(() => messages.seen.at(-1))
    .toEqual({ t: 'units', w: 2, h: 3 });
  expect(messages.seen.some((entry) => entry.w === 0)).toBe(false);

  window.dispatchEvent(new CustomEvent('hatch:widget-refresh'));
  await expect
    .poll(states.last)
    .toEqual({ status: 'ready', refreshable: true, refreshing: true });
  expect(
    messages.seen.filter((entry) => entry.t === 'refresh-started'),
  ).toHaveLength(1);
  document
    .querySelector('iframe')
    ?.contentWindow?.postMessage({ t: 'finish' }, '*');
  await expect
    .poll(states.last)
    .toEqual({ status: 'ready', refreshable: true, refreshing: false });

  states.stop();
  messages.stop();
});

test('reads the units the web view opened the page with', () => {
  expect(unitsFromHash('w=4&h=2')).toEqual({ w: 4, h: 2 });
  expect(unitsFromHash('#w=12&h=100')).toEqual({ w: 12, h: 100 });
  for (const hash of ['', 'w=13&h=2', 'w=4', 'w=1.5&h=2', 'w=4&h=0'])
    expect(unitsFromHash(hash)).toBeNull();
});

test('hears of a changed theme before there is a widget to run', async () => {
  const onChange = vi.fn<() => void>();
  function Page() {
    useThemeChange(onChange);
    return null;
  }
  await render(<Page />);
  window.dispatchEvent(new CustomEvent('hatch:widget-theme'));
  expect(onChange).toHaveBeenCalledOnce();
});
