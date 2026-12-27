/** One screen of the web UI whose file does not arrive (`lazy.test.tsx`).
 * Launch parameters: `failures`, how many times; `gone`, that the instance has
 * another build; `ahead`, that the page asked for it before it is shown. */
import { host } from 'nsh';
import { Button, If, Text, mount, signal } from '@hatch/ui';
import type { Page } from '../core/browser';
import './page-around';
import { lazy } from '../screens/lazy-screens';

const { failures, gone, ahead } = host.params as {
  failures: number;
  gone?: boolean;
  ahead?: boolean;
};
const { parent } = globalThis as unknown as { parent: Page };
parent.document.getElementById = () => ({
  textContent: JSON.stringify({ chunks: { 'Notes.js': '/files/notes.js' } }),
});
parent.fetch = () => Promise.resolve({ status: gone ? 404 : 200 });
// As a call the test can read.
parent.location.reload = () =>
  host.post('hatch.host.url.open', { url: 'reload' });

let tries = 0;
const Notes = lazy<object>(() => {
  tries += 1;
  return tries > failures
    ? Promise.resolve(() => <Text>The notes</Text>)
    : Promise.reject(new TypeError('Failed to fetch'));
});
const shown = signal(!ahead);
if (ahead) void Notes.load();

mount(() => (
  <>
    <If when={!shown()}>
      <Button label="Show the notes" onPress={() => shown.set(true)} />
    </If>
    <If when={shown()}>
      <Notes />
    </If>
  </>
));
