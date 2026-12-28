# App actions

The native capability `actions` lets a `native` App offer actions outside its
own window: in Siri and the Shortcuts app on Apple's systems, and on Android
when the user holds the Hatch icon. The App declares them in its manifest;
how is in `skills/building-apps/references/app-actions.md`. This page is the
contract between the platform, `@hatch/app/native` and the clients.

The iOS client offers them on iOS 17.2 and later ([below](#the-ios-client)),
the Android client on every version it runs on ([below](#the-android-client)).
The macOS client does on macOS 14 and later, in a build signed with a developer
certificate ([below](#the-macos-client)): a release is one
([desktop-release.md](desktop-release.md)), **a build of master is signed ad
hoc and offers none**.

| Part                                                   | What it does                                                          |
| ------------------------------------------------------ | --------------------------------------------------------------------- |
| `packages/hatch-manifest/src/app-actions.ts`           | What `app.actions` may declare, and its form as lists                 |
| `src/server/apps/native/actions.ts`                    | Lists what Apps offer now                                             |
| `AppService/ListAppActions`, `hatch app actions`       | That list for clients, people and Agents                              |
| `onAppAction`, `ActionError` in `@hatch/app/native`    | The App's side                                                        |
| `clients/phone-core/fixtures/app-actions`                   | Filling inputs and reading answers, as cases every client's core runs |
| `AppActionCenter`, `AppActionIntents` in `clients/ios` | The lists, the runs and the intents of the iOS client                 |
| `macos/intents`, `app_actions` in `clients/desktop`    | The same of the macOS client                                          |
| `AppActionCenter`, `Actions.kt` in `clients/android`   | The lists, the runs and the shortcuts of the Android client           |

## The declaration

`app.actions` is an object of at most 20 actions by name. It needs `actions`
in `app.native`: a deploy without it is refused. The reverse, the capability
with no action, deploys with a warning in the deployment log.

- **Action**: `title` (one line, at most 60 characters), `icon` (one of
  `GLANCE_ICONS`, optional) and `inputs` (optional). A name is a letter a-z,
  then at most 39 lowercase letters, digits or hyphens.
- **Input**: `type`, `title` (as above), `ask` (one line, at most 120, the
  question when the value is missing; without it a client asks with `title`)
  and `default`. A name is a letter a-z, then at most 39 letters or digits, a
  property the App's code can destructure.
- **Types**: `text`, `number`, `date` and `choice` with 1 to 20 distinct
  `options`. An action takes at most one input of each type. Apple fixes an
  intent's fields when a client is built, so there is one field per type, and
  the type says which input a value is for.
- **`default`** makes an input optional: a text of at most 300 characters, a
  number, one of the `options`, or for a date only `now`, the time of the run.

Names are a contract. A saved shortcut keeps
`<instance origin>#<app id>#<action name>`, so an action that is renamed is
gone from it; titles may change.

The actions belong to the deployment: a deploy or a rollback changes them and
nothing else does. The normalized manifest holds them as lists
(`app.actions: [{ name, title, icon?, inputs: [{ name, … }] }]`), because
`jsonb` does not keep the order of an object's keys, and the order is the
author's.

## Reading the list

`AppService/ListAppActions` answers `apps`: `app_id`, `slug`, `name`,
`icon_path` and `actions`, for every App whose live deployment declares some,
whose `actions` grant is in effect and which is not archived, in App id order
and in pages of `limit` Apps (default 50, at most 100) with `next_cursor`.
With `id` it answers for one App, by id or slug: no entry means that it offers
nothing now. An input's `default` is `default_value`, a JSON value.

A client asks every instance it is signed in to, at its start and when it
comes to the front, and keeps one list per instance and account. The macOS
client also reads again on `apps.updated`, `app.deployment.activated` and
`resync`. Signing out deletes that account's list. An action runs on the
instance its id names, whichever one is on screen.

## A run

1. The client fills the inputs and asks the user for what is missing. All
   questions come before the App starts, so that no run is half done.
2. It reads the App's actions again and refuses if the action is gone.
3. It sends the App `{ requestId, name, values, source }`, with `source`
   `shortcuts` or `launcher`:
   - **The App is open**, on screen or off, and was opened with the grant:
     its engine gets the event `hatch.app-action`. The handler runs beside
     the screen, on the deployment the App was opened with.
   - **Otherwise** a fresh engine with no window, with `host.params.surface`
     `"app-action"` and the request in `host.params.appAction`. It is granted
     the base calls and `hatch.native.actions.actionDone`, as an engine of a
     glance tap is with its own ([glance.md](glance.md#taps)). On macOS an
     App that is open since before the grant gets no second engine, as both
     would write its storage: the user reads "Reopen Garden to use this
     action."
4. The App answers `hatch.native.actions.actionDone`. The client takes it
   only for a request it waits for, stops an engine of its own, and gives up
   after 25 s. It cannot stop a handler in an open App, so an action that was
   reported as failed may still take effect there.

What was sent to an App is never sent a second time. The queue is that of
glance taps and background tasks: work of one App never overlaps, with the
exceptions named there. A run uses the user's session, so none starts on a
locked device. Only the user starts one, so there is no consent on the device
beyond the grant.

### Filling the inputs

`values.json` has the cases.

- An input takes the value of its type's field. No value, or an empty text,
  counts as missing: the `default`, or else a question.
- A choice that is not one of the options, exactly, is asked for, also where
  there is a default: a value the user gave is never silently replaced. iOS
  takes two ways to write one letter (`é`) as the same; the App gets its option
  as it declared it.
- A `date` is RFC 3339 with the time zone it was given in, or the device's.
- A field the action takes no input for is left out, and the client says so:
  "Log water does not use Text."
- Where nobody can answer, the run ends with the name of the missing input.

### The answer

`actionDone` takes `{ requestId, ok, say?, value?, error? }`. The SDK sends it
in this form; the client checks it all the same. `answers.json` has the cases.

- `say` is shown and spoken, cut after 300 Unicode code points.
- `value` is a string, the result of the shortcut's step; without it, that is
  `say`, or an empty text. The SDK sends a handler's string as it is and
  anything else as JSON. Over 64 KiB of UTF-8 the run failed: "Garden
  returned too much."
- `ok` other than `true` failed. `error` is `{ code, message? }`:

| `code`            | The user reads                                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| `failed`          | `message`, the text of an `ActionError`, cut as `say` is; blank or without it "Garden could not do this." |
| `value_too_large` | "Garden returned too much."                                                                               |
| `unknown_action`  | In an open App: "Reopen Garden to use this action." Else as `failed`                                      |
| any other         | "Garden could not do this."                                                                               |

An error that is not an `ActionError` goes to the App's console and never to
the user, because its text may hold anything.

### What else the user reads

| Case                                                | Text                                     |
| --------------------------------------------------- | ---------------------------------------- |
| Not signed in to the action's instance              | "Sign in to hatch.example.com in Hatch." |
| Grant revoked, App archived or deleted, action gone | "Garden no longer offers this action."   |
| The session has ended                               | "Open Hatch and sign in again."          |
| The instance does not answer                        | "Hatch cannot be reached."               |
| No answer in 25 s                                   | "Garden took too long."                  |
| The App to open is gone (iOS)                       | "Garden cannot be opened any more."      |

"Hatch" stands for the client's own name on the device, and the instance's
host for the name of an App the client does not know.

## The iOS client

It has two intents. **Run App Action** has the fields Action, Text, Number,
Date and Choice; **Open App** has the App. Apple fixes titles, fields and their
labels as a client is built, so an App's own words show only in the names of
its actions, the options of Choice, the questions and the answer. A saved
shortcut keeps the names `RunAppActionIntent` and `OpenAppIntent`, those of
their fields and the ids of what the user picked: none of them may change.

- **What the user picks from** is the kept list: the actions of the 50 Apps
  opened last on this device, those of the others by a search over the names of
  actions and Apps. Below an action is its App's name; among
  Apps of one name also the slug, on several instances the host. The list is
  read again, at most every 30 s, as the app starts, comes to the front or
  signs in, and as the user opens the choice, which waits up to 3 s for it.
  What a run reads goes into it. A read that fails changes nothing.
- **Open App** asks the instance where the App is, as its address may be another
  App's by now. After 3 s without an answer it goes to the one it knows; for
  an App it does not know yet it waits 10 s. The step is done once Hatch has
  the link: it does not say whether the App opened.
- **An id that is on no list still stands** in its shortcut, and the run says
  what is wrong with it. Signing in to the same instance again makes it work.
- **The result** of the step is text. `say` is the dialog that is shown and
  spoken; without it that is "“Log water” is done." Each field that is filled
  in and that the action has no input for adds a sentence to it. The client's
  own words are in the device's language. A `value` alone is not shown; that
  was checked on iOS only.
- **Time.** iOS gives an app in the background about 30 s, and none of it goes
  while a question waits for the user. The 25 s therefore begin after the last
  answer, and contain the check of the App's grant.
- **Siri** knows "Run Log water in Hatch" and "Open Garden in Hatch", in
  English and Chinese, for what is suggested. Any shortcut runs by its name.
- **The app of one App** ([standalone-ios.md](standalone-ios.md)) offers that
  App's actions alone, without its name below them, and no Open App. Siri knows
  "Log water in Garden", with the name under its icon.

## The macOS client

It goes by the rules of the iOS client and has the same two intents, with the
same names, fields and ids. The system takes intents from Swift only, so
`clients/desktop/macos/intents` declares them and asks the core
(`crates/core/src/apps/app_actions` and `host/app_actions.rs`) for everything
through one function, in JSON (`app/src/platform/macos_shortcuts.rs`).

- **Only a signed build has them.** macOS starts no app without a team id for
  an intent, so `scripts/bundle-macos.sh` builds the Swift part in with
  `--identity` alone, and `--to-sign` for a release, which is signed later
  ([desktop-release.md](desktop-release.md)). Any other build has none of it,
  and Shortcuts lists nothing that would not run. Hatch has to be in an Applications folder.
- **From macOS 14**, as the choice in Choice follows the action
  (`@IntentParameterDependency`). Hatch itself runs from 13.
- **The application of one App** offers none; Hatch offers that App's.
- **Hatch started for a shortcut shows nothing** (`host/quiet.rs`): no window,
  no platform UI, no server of an App, no look for updates. Where the Keychain
  would ask the user, the run ends with "Open Hatch once, then try again." It
  ends 2 minutes after the last run, question or search, and not while an App
  plays. Opening Hatch meanwhile makes it as the user starts it, and what runs
  goes on. Where Hatch opens at login it stays, as it does then: whether the
  system tells the two starts apart is not known. Open App shows Hatch in any
  case, and does so before the session is read: the Keychain may then ask.
- **The Keychain** asks once for a session, however many runs and lists wait for
  it. The 25 s of a run go on meanwhile; an answer that comes later counts for
  the next one.
- **Icons.** An App's icon is beside its name, of the 60 Apps shown first; they
  are kept with the list and go with it at a sign-out.
- **The list** is read at the start and in the front only for sessions this
  run has read already, so that a start brings no Keychain question for every
  instance. Shortcuts opening the choice reads it for all. In the 10 s after
  Hatch told the system of a change it does not either: the system then asks
  for the choice by itself.

## The Android client

Actions are launcher shortcuts there. Android has no voice for them, and
nothing outside Hatch gets a step's `value`: an answer needs `say`.

- **Behind the icon.** Touching and holding the Hatch icon shows at most four
  actions, two of an App at most, from the App the user opened last on. A
  launcher may show fewer. The picture is the action's own `icon`, else the
  App's icon, else a bolt. The long label is "Log water · Garden", with the
  slug and the host as on iOS; a launcher that shows only the short one gets
  "Log water", or the long one where two of the titles are alike.
- **Pinned.** The user puts one on the home screen in their launcher's own
  way, or any of an App's from its page in Hatch (Apps, the App's details,
  "Add to home screen"; `hatch.host.actions.pin` in
  [platform-ui-host.md](platform-ui-host.md)). A pinned action keeps its id;
  its title and picture follow the list.
  It is turned off, "This action is no longer available.", once its instance
  answered in full and the action is not there, and on again when it is back.
  A read that fails and a sign-out turn nothing off: a pinned one then says
  what is wrong when it is pressed. What the icon itself shows goes with the
  sign-out.
- **The lists** are read, at most every 30 s, as the app starts, comes to the
  front or signs in, and by each run.
- **A press** opens a card over the home screen (`ActionActivity`), not Hatch.
  It asks everything that is missing on one form, with each input's `ask`. A
  `date` starts at the present, for the user to change. **An input with a
  `default` is never asked for**, as the launcher has nowhere to give one: the
  run takes the default. Then the card shows that the action runs, and `say`,
  or "“Log water” is done.". An answer leaves by itself after some seconds, a
  failure once the user closes it.
- **Leaving the card** ends the questions with nothing run, once the user
  cancels or goes back; a form left by Home or a dark screen is still there on
  return. An action that runs goes on without its card. The user is told of its
  end by a notification with the App's whole text. Where Hatch may show none
  (from Android 13 on it has to be allowed to, and it does not ask for this
  alone), it keeps the end and shows it the next time one of its screens or
  cards is in front, until the user closes it. An action that then needs an
  answer does not run, and that is told the same way. A sign-out takes away
  what the account's runs said. No toast: Android shows none without that
  permission either.
- **The run belongs to the process**, which a job without any of its values
  keeps alive. If Android ends the process all the same, the run is gone, and
  is not made again: it may have been done.
- **Who may start one.** The card is not exported, so only the system, for a
  shortcut Hatch made, and Hatch itself start it. Its intent holds the id
  alone, which is checked like any other text. On a locked device it closes
  and runs nothing.
- **The app of one App** ([standalone-android.md](standalone-android.md))
  shows its App's first two actions above Reload and Settings, without the
  App's name.
