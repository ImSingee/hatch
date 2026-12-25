# Background tasks on the device

Read this reference when a native App (`app.runtime: 'native'`) should do
something on the user's phone while it is not open.

## Is a device task the right tool?

Usually not. Work that can run on the server belongs in an App task (cron or
manual), which runs on time, on every day, with a history. Use a device task
only for what lives on the device:

- **Sending what was saved offline**: the user wrote something without a
  network, and it should go out before they open the App again.
- **Fetching ahead**, so the next open shows fresh data at once.

A phone runs a device task when it likes, often hours late. It runs none in Low
Power Mode (Battery Saver on Android), while background refresh is off for
Hatch, after the user force-quits Hatch until they open it again (on Android:
force-stops it in the settings), or where the App was never opened.
So never promise a time, and always do the same
work when the App opens. For something the user must hear about, send a
notification from the backend.

Hatch's native iOS and Android apps offer `background-task`; other shells do
not yet. Whether iOS runs tasks as often as you hope is not proven, so tell the user it
is best effort.

## Declaring and registering

Declare `background-task` in `app.native` and have it granted
([Native capabilities](native-capabilities.md)). The tasks themselves are
code: call `backgroundTasks` once, first thing in the entry module.

```tsx
import { backgroundTasks } from '@hatch/app/native';
import { mount } from '@hatch/ui';
import { App } from './app.tsx';
import { sendOutbox } from './custom/outbox.ts';

if (
  !backgroundTasks({
    outbox: { everyMinutes: 60, run: ({ deadline }) => sendOutbox(deadline) },
  })
) {
  mount(() => <App />);
}
```

- It returns `true` in an engine the phone started for a task: render
  nothing then. An App that also uses `onGlanceAction` checks both.
- The object is the App's whole list. A task left out of it is gone.
- `everyMinutes` is the least time between runs, 15 to 10080. Names have
  letters, digits, `-` and `_`; at most 8 tasks.
- If the App is open when a task is due, `run` is called in the open App, and
  the user may come back to it meanwhile. So `run` must not navigate or show a
  dialog or a toast.
- A task has the App's backend, Data Tables and `Storage`. Use no other native
  capability in `run`: it has none when the phone starts the App for the task.
- `run` has up to 25 s and must end before `deadline`. Await everything,
  `Storage` writes included: the engine stops right after. Throw to report a
  failure; after 3 in a row the task runs less often.

## An outbox that sends nothing twice

The phone can stop a run at any moment, also after a request left and before
the App noted it. The next run then sends that item again. Give each item an
id when the user makes it, and have the backend ignore an id it knows. Items
fail one by one, too: one the backend refuses must not hold up those behind
it, nor be lost. Have the backend say so in its answer: an error's code can
come from a proxy on the way that the request never got past.

```ts
// app/custom/outbox.ts: only files in app/custom/ may import from `nsh`
import { Storage } from 'nsh';
import { notes } from '../api.ts'; // a Connect client on createAppTransport()

type Item = { id: string; text: string };
const waiting = 'outbox/';
const refused = 'refused/';

/** One entry per item: two writers never replace each other's list. */
export async function queue(text: string) {
  const item: Item = { id: crypto.randomUUID(), text };
  await Storage.setItem(waiting + item.id, JSON.stringify(item));
}

/** What the backend refused: show it, so the user can correct or delete it. */
export async function refusedItems() {
  const keys = (await Storage.keys()).filter((key) => key.startsWith(refused));
  const saved = await Promise.all(keys.map((key) => Storage.getItem(key)));
  return saved.flatMap((item) => (item ? [JSON.parse(item) as Item] : []));
}

/** Also call it when the App opens. Throws if an item is to be sent again. */
export async function sendOutbox(deadline = Infinity) {
  let failure: unknown;
  for (const key of await Storage.keys()) {
    if (!key.startsWith(waiting)) continue;
    const saved = await Storage.getItem(key);
    if (!saved) continue;
    const item = JSON.parse(saved) as Item;
    // Keep a second to save what came of it; the rest goes next time. A
    // slow item leaves time for those behind it.
    const timeoutMs = Math.min(deadline - Date.now() - 1_000, 10_000);
    if (timeoutMs < 4_000) break;
    try {
      const answer = await notes.addNote(
        { id: item.id, text: item.text },
        { timeoutMs },
      );
      if (answer.refused) await Storage.setItem(refused + item.id, saved);
      await Storage.removeItem(key);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
```

```ts
// backend, in addNote: what it will never take is an answer, not an error
if (text.length > 10_000) return { refused: true };
// The item's id is the primary key.
await db.insert(notes).values({ id, text }).onConflictDoNothing();
return { refused: false };
```

- Keep one `Storage` entry per item. A list in one entry that is read, held
  while a request runs and written back loses what was added meanwhile.
- Remove an item only after the backend took it, or once it is kept apart as
  refused. Every error means that it is sent again, so check in the method
  itself what it refuses for good, not in rules that throw before it runs.
- Report a failure only for what can be tried again. A run that fails for an
  item the backend never takes would slow the whole task down.

## Telling the user

`backgroundTaskStatus()` says whether tasks run here and how the last ones
went:

```ts
const { available, reason, tasks } = await backgroundTaskStatus();
```

When `available` is false, say so instead of promising: `refresh-off` (the
user can turn Background App Refresh on for Hatch in the phone's settings, or
on Android allow Hatch to use the battery in the background),
`restricted`, `low-power`, or `unsupported` (another shell, or no grant). Each
task has `dueAt`, `failures` and `lastRun` (`done`, `failed` or `timedOut`).
This history is on that phone only; no CLI command reads it.
