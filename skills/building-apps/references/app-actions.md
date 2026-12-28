# Actions in Siri, Shortcuts and behind the icon

Read this reference when the user wants to do something in a native App
(`app.runtime: 'native'`) without opening it: by voice, from a shortcut or an
automation, or from the Hatch icon.

Hatch for iPhone and iPad runs them, on iOS 17.2 or later, and Hatch for Android.
Hatch for Mac does only in a build that a developer signed with a certificate,
not in the one people download: tell the user so before you build this for it.

On the iPhone, and on such a Mac from macOS 14, the user finds them in the
Shortcuts app under Hatch, as "Run App Action": they pick the action, and fill or
leave empty the fields Text, Number, Date and Choice. The fields always have
these names, so an input's `ask` has to say what it is about. Siri runs a
shortcut by the name the user gave it, and without one "Run Log water in Hatch".
New actions appear there once the user opened Hatch again after the deploy.

On Android there is no voice and no automation. Touching and holding the Hatch
icon shows up to four actions, of each App **the first two it declares**, from
the App opened last on; from there the user can drag one to the home screen, and any other of the
App's from its page in Hatch: Apps, the App's details, "Add to home screen". So
put the most used first, and keep titles short: a launcher cuts them after about
12 letters. A press opens a small card that asks for what has no default, runs
the action and shows `say`. Inputs with a default are not asked for there: where
the user should choose each time on Android, leave the default out.

## Declaring

```ts
app: {
  entry: 'app/main.tsx',
  runtime: 'native',
  native: ['actions'],
  actions: {
    'log-water': {
      title: 'Log water',
      icon: 'droplet',
      inputs: {
        amount: {
          type: 'number',
          title: 'Amount',
          ask: 'How many millilitres?',
          default: 250,
        },
        drink: {
          type: 'choice',
          title: 'Drink',
          options: ['Water', 'Tea'],
          default: 'Water',
        },
      },
    },
    'next-watering': { title: 'When do I water next?' },
  },
},
```

- Input types: `text`, `number`, `date`, `choice`. An action takes **at most
  one input of each type**. Two numbers do not fit: make two actions, or let
  one `text` hold both.
- `default` makes an input optional; without it the user is asked, with `ask`.
  For a `date` the only default is `'now'`.
- At most 20 actions, titles of 60 characters, `ask` of 120, 20 options.
  Action names have lowercase letters, digits and hyphens; input names letters
  and digits. `icon` is one of the [glance icons](glance.md).
- **Names are for good.** A saved shortcut keeps the action's name, so renaming
  one breaks it. Add actions and change titles instead. An input the user must
  now give stops an automation that nobody watches: give new inputs a default.
- Offer the two or three things the user does most, each complete in itself.

After the deploy the user grants the capability, or you do when they ask:

```sh
hatch app native grant <app> actions --json
hatch app actions <app> --json
```

## Running them

```tsx
// First thing in app/main.tsx
import { ActionError, onAppAction } from '@hatch/app/native';
import { mount } from '@hatch/ui';
import { api } from './custom/api.ts';
import { App } from './app.tsx';

const headless = onAppAction({
  'log-water': async ({ amount, drink }: { amount: number; drink: string }) => {
    if (amount <= 0) throw new ActionError('The amount must be more than 0.');
    const { total } = await api.log({ amount, drink });
    return { say: `Logged. ${total} ml today.`, value: total };
  },
  'next-watering': async () => ({ say: await api.nextWatering() }),
});
if (!headless) mount(() => <App />);
```

- It returns `true` in an engine started for one action: render nothing then.
  With the other entry points, call each and render when none returned `true`:

  ```tsx
  const headless =
    onAppAction(actions) || onGlanceAction(tapped) || backgroundTasks(tasks);
  if (!headless) mount(() => <App />);
  ```

- `values` has every declared input: a number for `number`, a string for the
  rest, `date` as `2026-12-26T09:30:00+08:00`. Its offset need not be the
  user's: read it as an instant (`new Date(value)`), not by its digits.
- `say` is read aloud: one or two short sentences, at most 300 characters.
  `value` goes to the next step of the shortcut as text (JSON unless it is a
  string, at most 64 KiB); without it that step gets `say`. A `value` alone is
  not shown or read out, so return `say` for an answer the user waits for.
- Throw an `ActionError` with a sentence for the user, at most 300 characters
  too. Any other error only tells them that the App could not do it.
- A handler has 25 seconds and may run while the user has the App open: do not
  navigate or show a dialog or a toast.
- The user may run an action again after one that took too long, so an action
  must be safe to repeat; where it adds something, let the App undo it.
- An action runs with the user's session, never on a locked device.
