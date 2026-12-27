# Native capabilities

Read this reference when a native App (`app.runtime: 'native'`) needs a
device feature the web cannot give it: work in the background, a menu bar
item, a Live Activity, audio and video or recording, full screen, home
widgets, HTTP from other devices, actions in Siri and Shortcuts, alarms, or
health data.

Hatch's Mobile and Desktop apps (the shells) implement each capability once,
for every App. An App asks for a capability by declaring it; it can use the
capability only after the platform grants it, and only in a shell that
offers it. The web Desk offers none.

## Declaring

List the capabilities in `app.native`, by id, with static params where the
capability takes them:

```ts
app: {
  entry: 'app/main.tsx',
  runtime: 'native',
  native: [
    'widget',
    'background-task',
    { id: 'health', params: { types: ['steps', 'sleep'] } },
    'media',
  ],
},
```

| Id                | What it is                                                      | Params                                                                                                                                                                                    | Sensitive         |
| ----------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `background-task` | Work the device runs while the App is not open                  |                                                                                                                                                                                           | no                |
| `menu-bar`        | An item in the macOS menu bar                                   |                                                                                                                                                                                           | no                |
| `live-activity`   | A Live Activity on the lock screen, or its Android notification |                                                                                                                                                                                           | no                |
| `media`           | Native audio and video; `capture` records                       | `capture`: `camera`, `microphone`                                                                                                                                                         | only with capture |
| `fullscreen`      | The App fills the screen without the shell's chrome             |                                                                                                                                                                                           | no                |
| `widget`          | Home-screen and desktop widgets                                 |                                                                                                                                                                                           | no                |
| `device-http`     | HTTP requests other devices make to this device                 | `access`: `open`                                                                                                                                                                          | yes               |
| `actions`         | Actions in Siri, Shortcuts and behind the icon                  |                                                                                                                                                                                           | no                |
| `alarm`           | Alarms that ring when the device is silenced                    |                                                                                                                                                                                           | yes               |
| `health`          | Health data of the declared `types`                             | `types`: `steps`, `distance`, `active-energy`, `heart-rate`, `resting-heart-rate`, `blood-oxygen`, `respiratory-rate`, `sleep`, `mindfulness`, `workouts`, `weight`, `height`, `body-fat` | yes               |

- Declare only what the App uses, and the fewest param values. A deploy
  rejects an unknown id, a repeated id, a param or value outside this table,
  and `app.native` in a web App.
- Declaring never blocks a deploy and needs no compatibility change. It only
  asks: the declaration does nothing until the capability is granted.
- Hatch's native iOS app offers `background-task`, `media` and `device-http`;
  on iOS 17 and later also `widget` and `live-activity`, from iOS 17.2
  `actions`, and on iOS 26 and later `alarm`. Its Android app offers
  `background-task`, `media`, `widget`, `live-activity`, `alarm`, `actions` and
  `fullscreen` ([below](#full-screen)), and Hatch for Mac offers `menu-bar`,
  `media`, `fullscreen` and `device-http`. No shell offers any other capability
  yet. Declare one only when the user asks for it, and build the App so it
  works without it (below).
- `widget`, `live-activity` and `menu-bar` are used from the backend:
  [Home-screen widgets, Live Activities and the menu bar](glance.md).
- `alarm` rings on the phone with the App closed: [Alarms](alarms.md).
- `device-http` lets other devices on the user's network ask the App
  directly: [A server on the device](device-server.md). Add `access: ['open']`
  only for devices that cannot send a key.
- `media` plays sound and video: [Sound and video](media.md). Recording
  (`capture`) has no calls yet, so do not declare it.
- `actions` goes with a list of them, `app.actions`: a deploy with that list
  but without the capability is refused. Hatch for iPhone and Android offer
  them: [Actions in Siri, Shortcuts and behind the icon](app-actions.md).
- `background-task` is for work that lives on the device: sending what was
  saved offline, or fetching ahead. The phone decides when it runs. Work that
  can run on the server belongs in an App task:
  [Background tasks on the device](background-tasks.md).

An icon on a phone's home screen that opens the App is no capability and needs
nothing from the App: any App with a UI can have one. Run
`hatch app shortcut enable <app>` and give the user the address it prints.

## Granting

The user grants a capability on the App's manage page (Native capabilities),
or you do with the CLI when the user asks you to:

```sh
hatch app native list <app> --json
hatch app native grant <app> health --json
hatch app native grant <app> health --param types=steps --json
hatch app native revoke <app> health --json
```

- `list` shows each declared capability with its state: `granted`,
  `ungranted`, `lapsed` (granted, but the live deployment declares none of
  the param values the grant names; not in effect, so grant again;
  `device-http` stays `granted` then, with empty `effectiveParams`, for who has
  the server's link) or `undeclared` (a grant kept from a deployment that declared it; not in
  effect). A grant applies only to what the live deployment
  declares, so deploy the declaration first, then grant.
- `grant` without `--param` grants every declared value; `--param` grants a
  subset. A grant you make is recorded as the platform Agent's.
- Grant a sensitive capability only when the user asked for it in this
  conversation. Never grant to get past an error.
- A shell applies a grant or revoke when it next starts the App: when the
  user opens it while it is not running, or reloads it. An App already
  running keeps the grant it started with. `device-http` is the exception: a
  revoke stops the App's server on every Mac that is online, and within a minute
  on an iPhone or iPad where it is on, and deletes the user's consent and the
  server's key there, so links given away before do not work again, also after a
  new grant. Say so before you revoke it. Do not promise it for a device that
  cannot follow: one that cannot read the grant lets others in for up to two
  minutes more; a Mac that is offline follows when it is back, and an iPhone or
  iPad whose server is off when Hatch is next opened there, unless the
  capability is granted again by then, and its links go on working (for a link
  that leaked, `renewLink` in the App on that device); one whose disk refuses to delete the key has it again if Hatch
  restarts before a write works.

## Using a capability

```tsx
import { native } from '@hatch/app/native';

if (await native.supports('health')) {
  // offer the feature
}
```

- `native.supports(id)` is true only where the shell offers the capability
  and the App holds the grant. It is always false on the web, so every screen
  must work without it: hide or replace the feature, never show an error.
- `native.call(id, method, args)` calls a capability (each capability
  documents its methods when it lands). It fails with code
  `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` when `supports(id)` is false; an
  unknown method fails with `ERR_NSH_HOST_ERROR` (no handler of that name),
  and a capability's own errors keep their codes.
- A capability's native components render nothing in an App that does not
  hold it.

## Consent on the device

Sensitive capabilities (see the table) have a second gate: the first time the
App uses one on a device, the shell asks that device's user, naming the App.
A yes stays on the device, per App and signed-in account (signing out
removes it). A refusal makes the call fail with `not_consented`, and that run
of the App is not asked again: only one that starts anew is, after the user
closed or reloaded the App, not when they come back to one that still runs.
The user is asked only while the App is on screen, so make the first call
when they do something that needs it; not from a
background task. A Desk widget fails with `not_in_front` until they allowed it
in the App. The platform grant and the device consent are separate: neither
replaces the other, and you cannot grant consent from the CLI.

## Full screen

For slides, a game, a picture or a video: something the user wants to see
without the shell around it. An App does not need it to use its page's space.

```tsx
import { HostCallError, native } from '@hatch/app/native';
import { fullscreen } from '@hatch/app/native/fullscreen';
import { Button, Toast, signal } from '@hatch/ui';

const can = signal(false);
const full = signal(false);
native.supports('fullscreen').then((yes) => can.set(yes));
fullscreen.onChange((active) => full.set(active));

async function present() {
  try {
    await fullscreen.enter();
  } catch (cause) {
    if (!(cause instanceof HostCallError)) throw cause;
    Toast.error('Could not fill the screen', cause.message);
  }
}

// In the page:
{
  can() ? (
    <Button
      label={full() ? 'Leave full screen' : 'Present'}
      onPress={() => (full() ? fullscreen.exit() : present())}
    />
  ) : null;
}
```

- Call `enter()` as the user presses something. It fails with `needs_touch`
  more than five seconds after their last touch, or when they left full
  screen and touched nothing since: never go back in from `onChange`. While
  a screen reader runs no touch is needed, except in the five seconds after
  the App left full screen. It
  fails with `not_in_front` while the App is not on screen or a dialog of the
  system is open, on a phone any dialog (close the App's own first), and with
  `failed` when the system does not make the change.
- The user leaves by going back on a phone and with Esc on a Mac, and the App
  hears neither: with a dialog of its own open, too, the first Esc leaves full
  screen. The shell also leaves by itself, for example when a phone's client
  goes to the background or asks the user something. Take the state from `onChange`, never from what the App
  asked for.
- Still show a way out in the App. Put "back" or "pause" on a button the user
  sees, or on a key other than Esc: on a Mac Esc never reaches the App while it
  is full screen.
- `Page` keeps its content clear of a camera at the top. Nothing keeps clear
  of one at the side, as on a phone turned sideways, and a component in
  `app/custom/` has to keep clear by itself.
- NSH's `statusBar` prop does nothing in an App.
