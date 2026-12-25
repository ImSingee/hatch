/**
 * Test fixture of both phone clients' tests: engines of one App on one storage
 * directory, an App on screen and a glance tap's. Each engine saves
 * `host.params.save` under its own key, and reports every entry it sees
 * (through `hatch.nav.setTitle`, a call Hatch grants) once it saved and
 * whenever another engine changed one. With `host.params.count` it goes on
 * counting under that key, as an App at work does.
 */
import { host, mount, Storage, Text } from 'nsh';

async function report() {
  const entries: Record<string, string | null> = {};
  for (const key of await Storage.keys()) {
    entries[key] = await Storage.getItem(key);
  }
  await host.call('hatch.nav.setTitle', { title: JSON.stringify(entries) });
}

async function run() {
  const save = host.params.save as string | undefined;
  if (save) await Storage.setItem(save, 'saved');
  await report();
  const count = host.params.count as string | undefined;
  for (let next = 1; count; next += 1) {
    await Storage.setItem(count, String(next));
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

Storage.on('change', () => void report());
void run();
mount(() => <Text>storage probe</Text>);
