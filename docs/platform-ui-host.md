# Platform UI and its host

`packages/hatch-platform-ui` (`@hatch/platform-ui`) is the Hatch platform UI
written in NSH TSX with `@hatch/ui`. A native app (the desktop, iOS and
Android shells) embeds it as a built-in bundle and answers the `hatch.host.*`
calls below; the UI talks to the instance itself, as the Mobile app does.
It has two sections: the Agent (the chat list and a chat) and the
instance's Apps, which the host runs.

This document is the contract for anyone writing a host. The types and
validators are in `app/host/contract.ts`; keep the two in step.

## Layout

| Path                     | What it is                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `app/main.tsx`           | The built-in bundle: connects to the native host over `hatch.host.*` (`app/host/bridge.ts`).                                   |
| `app/dev.tsx`            | The dev harness: the same screens with a mock host (`app/dev/mock-host.tsx`) signed in to a local instance.                    |
| `app/host/`              | The contract, the `HostApi` the screens use, the bridge and the attachment picker.                                             |
| `app/core/`              | Instance access (Connect JSON, run routes, the event stream), chat state, the transcript, Apps and App sessions.               |
| `app/screens/`           | `Root` (host and sign-in state, the sections), `Agent` (list and detail), `Chat`, `Apps` (list and the open App).              |
| `locales/`               | `en.json` (source) and `zh-CN.json`, loaded with `nsh/i18n`.                                                                   |
| `scripts/prepare.ts`     | Lays the root out for NSH: `@hatch/ui` from `sdk-internal/ui/src`, `nsh.json` and `app/tsconfig.json` (generated, gitignored). |
| `scripts/dev-sign-in.ts` | Signs the harness in and writes `app/dev/instance.gen.ts` (gitignored).                                                        |

The package is an NSH app root, not a pnpm workspace member. Each entry
picks its host adapter, so the harness's credential code never reaches the
built-in bundle.

## Running it

```bash
pnpm platform-ui:prepare
```

Run it again after you edit `sdk-internal/ui/src`, since the copy under
`.hatch/sdk` does not follow the source.

```bash
HATCH_DEV_PASSWORD=... pnpm platform-ui:sign-in --origin http://localhost:3000 --email you@example.com
```

This signs in with email and password and writes the instance, the session
token and the user to `app/dev/instance.gen.ts` (mode 600, gitignored). The
password comes only from `HATCH_DEV_PASSWORD`. Use
`pnpm platform-ui:sign-in --sign-out` to clear it.

```bash
cd packages/hatch-platform-ui && nsh run app/dev.tsx
```

The harness runs on the current platform; add `--target ios` (or `android`)
to run it on a simulator. The UI takes plain `http://` only on loopback, so
on the Android emulator forward the port (`adb reverse tcp:3000 tcp:3000`)
and keep `localhost` as the origin. A refused token signs the harness out; sign in
again to continue.

Tests:

- `nsh test app/agent.test.tsx` plays a host (`OpenOptions.host.handlers`)
  and a stubbed instance on every look: paging and unread, rename and delete,
  answering a question and following the reply, contract and sign-out
  refusals. `test/nsh.test.ts` runs it, and `nsh check` on both entries, from
  Vitest in a fresh copy.
- `nsh test app/apps.test.tsx` plays a host that runs Apps: opening an
  App into the host's view and closing it, the host ending a session, the
  host's open errors, a host without Apps, the tab bar on phones, and the
  instance origin and chat links as NSH's own `URL` writes them.
- `nsh test app/desk.test.tsx` plays a 1.2 host and a stubbed instance:
  native widgets opened at the units of the width on show, started,
  refreshed and stopped as the Desk leaves; a widget the host ended; a host
  without `widgets`; web widgets signing in once; automatic refresh;
  pinned Apps and `apps.navigate`.
- `nsh test app/notifications.test.tsx` plays a host and a stubbed
  instance with its event stream: the stream and its unread marker (what
  was past the read position when the section showed, kept past a reload
  that no longer lists the first unread ones, and less only the
  notifications the instance counted as unread that are deleted since:
  before the stream first lists them, from older pages, in any order;
  the first unread one deleted in pages not loaded, and the jump past it),
  marking read only while the stream and its newest row show, and again
  after a failed mark, answering inline and on the detail, a draft that
  survives a reload, carries to the detail and back to the stream changed
  there, and an edit that redraws the card, delete (here and elsewhere,
  under a page pushed meanwhile), a detail or history read again that
  failed, versions (paged on only from the first page that gave the
  cursor, kept when read again unchanged, and read again when an edit
  lands between the two reads), App links,
  push settings with and without `hatch.host.push` (a read older than a
  change shown left out, and a failed one read again), an opened push before
  and after the section showed, and the phone's tab badge.
- The other `test/*.test.ts` files are unit tests of the contract
  validators, App session state, the transcript, session paging,
  notification reply forms and section state, links and locale parity.

`nsh test --target ios|macos` cannot play a host, so screenshots on a real
host come from `app/dev.tsx` against a local instance.

## Contract version

The UI sends its contract version first; the host answers the range of
majors it serves and the optional calls it implements.

- **Major 1**, minor 3. **Minor 1** finalized the App session calls
  (`apps.*`). It added fields to `apps.open`'s request, its error answer
  and `presentation`, all readable by a host written for 1.0. It also
  redefined `apps.attach`: 1.0 named the target by a view `id`, and 1.1
  names it by the `viewId` prop of the `HatchAppSurface` component and
  adds the `attached` answer. No 1.0 host implemented `apps.attach`, so no
  host reads the old target. A host that serves no range including 1 gets no
  screens: the UI shows "Update the app" and makes no other `hatch.host.*`
  call. The library calls below are not versioned and may still come.
- **Minor 2** added the Desk's widgets: a
  `widget:<id>` surface for `apps.open` with its `widget` field, the
  `widgets` capability with the `widgets.units` and `widgets.refresh`
  posts, and the `widgets.*` and `apps.navigate` events (all below,
  marked 1.2). A 1.1 host lists no `widgets` and gets none of them: the
  Desk then shows each native widget as not shown on this device, and
  web widgets work as on any host.
- **Minor 3** added push on the device: the `push` capability with the
  `push.get`, `push.set` and `push.openSettings` calls and the
  `push.changed` and `push.opened` events (all below, marked 1.3). A 1.2
  host lists no `push` and gets none of them: the Notifications settings
  then say push is not available on this device.
- A minor version adds calls or fields. The UI calls an optional method only
  when the host lists its capability, so an older host keeps working.
- A change that breaks a call or a payload takes a new major. A host may
  serve two majors while UIs move over.

## Calls

All calls go through NSH `host.call` (request and answer), `host.post` (no
answer) and `host.on` (events from the host). Every name below is granted
in the built-in `nsh.json` (`capabilities.host`). `test/contract.test.ts`
keeps that grant equal to the calls `app/host/contract.ts` defines plus
those `@hatch/ui` makes; this list is kept by hand.

### Required

#### `hatch.host.hello`

The first `hatch.host.*` call. The UI makes no other `hatch.host.*` call
until it gets an answer. `@hatch/ui` may make its own library calls (such
as `hatch.theme.get`, while it mounts) before this one and whatever the
answer; a host may refuse them.

Request:

```ts
{ contract: { major: 1, minor: 3 }, ui: '0.1.0' }
```

Answer:

```ts
{
  contract: { min: number; max: number }; // integers, 1 <= min <= max
  host: { name: string; version: string; platform: string };
  capabilities: string[]; // optional calls, without the `hatch.host.` prefix
}
```

Capability names the UI does not know are ignored. An invalid answer or a
range without 1 stops the UI.

#### `hatch.host.session.get`

The instance and the signed-in user. Request: `null`. Answer:

```ts
{
  origin: string; // https://host[:port], no path (see below)
  token: string;  // a Better Auth session token, sent as Authorization: Bearer
  user: { id: string; name: string; email: string | null };
} | null // null while signed out
```

The UI keeps the token in memory only, never in storage. It sends no
request while signed out. It writes the origin as the URL standard writes
an origin (`new URL(origin).origin`: lower case, no default port, an IPv4
address in dotted decimal, an IPv6 address compressed), so `https://127.1`
and `https://127.0.0.1` are one instance, and compares every other origin
(a response's, a link's) written the same way. Every request carries the token, so the origin
must be HTTPS; plain `http://` is taken only for `localhost`, `127.0.0.1`
and `[::1]`, which never leave the device, as in the Mobile app. Any other
`http://` origin is an invalid answer.

#### `hatch.host.session.expired` (post)

The instance refused the token (HTTP 401). Payload:
`{ origin: string; token: string }`, the refused pair, posted once per
token. `origin` is the normalized origin (see `session.get`), which may be
spelled differently from the one the host sent: a host matches the post by
`token`, the session's own secret, and compares origins only after
normalizing its own the same way (for example Rust's `url` crate,
`Url::origin().ascii_serialization()`). The host signs in again (or signs
out) and sends `hatch.host.session.changed`.

### Optional

#### `hatch.host.url.open` (capability `url.open`)

Request: `{ url: string; mode: 'browser' | 'inApp' }`. Answer:
`{ opened: boolean }`. Without the capability, the UI opens links with NSH
`openUrl` (schemes `https`, `http`, `mailto`).

The UI asks only for links a chat may open (`app/core/links.ts`, as the
Mobile app decides): an absolute `https:`, `http:`, `mailto:` or `tel:`
URL, with a relative link resolved against the instance origin. It never
asks for another scheme (`javascript:`, `data:`, `file:` and the like), a
web address carrying a user name or password, an address whose path stays
percent-encoded after decoding, or the sign-in handoff
(`/api/auth/handoffs/`) on the instance's host, over `http` or `https` and
any port, with the host's trailing dots dropped and an IPv4-mapped IPv6
address read as its IPv4 one. A host may still refuse a link it does not
open.

#### `hatch.host.camera.capture` (capability `camera.capture`)

Takes one photo for the next message. Request: `null`, with no time limit.
Answer: `{ name: string; type: string; data: string }` (`data` is the image
bytes in base64), or `null` when the user cancelled. The attach menu offers
**Camera** only where the host lists it.

A photo, from the camera or the photo library, goes with the message as an
image the model sees (the run API's `images`), not as a file. The instance
takes JPEG, PNG, WebP and GIF, at most 8,000,000 base64 characters each,
and six photos and files together per message; the UI also keeps a
message's photos within 24,000,000 base64 characters in all, to fit the
request. So a host scales the photo down (the UI asks NSH `Picker` for a
longer side of 1280 pixels, as the Web UI does) and encodes HEIC as JPEG.
The UI shows a photo it cannot send as such on its chip. Photos and files
always use NSH `Picker` inside the engine; files are uploaded as
attachments, and files over 25 MB are refused, as the instance does.

#### App sessions: `hatch.host.apps.open`, `apps.attach`, `apps.close`

Capabilities `apps.open`, `apps.attach` and `apps.close`. The host runs
Apps: a `native` App on its NSH runtime from the signed package it fetches
and verifies itself (`AppService.GetAppPackage`, `GetAppRuntimeTrust`,
`GetApp` for the grants), a `web` App in a web view it signs in with its
own credentials (a sign-in handoff, as the Mobile app opens
`/app/<slug>/embed/`). The UI never builds an App address with a token or
a handoff in it. Each App session is one engine (or web view) that the
host's session manager owns: it outlives the views that show it, until the
UI or the user closes it or the host ends it.

The UI lists Apps with `AppService.ListApps` and opens only one with a live
deployment. The list names no frontend runtime, so opening reads the App
with `AppService.GetApp` first (as the Mobile app does); a live App without
a frontend has nothing to open, and the UI says so without asking the host. Without `apps.open` and `apps.close`, the Apps screen offers
**Open in browser** instead, which opens the instance's App page
(`<origin>/app/<slug>/`, which signs in on its own) with `url.open`.

`apps.open` runs an App, or finds the session that already runs it for that
`surface` and signed-in user: opening a running App again answers its
session (and brings a window of its own to the front). The UI opens an App
when the user picks it, keeps it running while another one shows, and asks
again after a session ended. Request:

```ts
{
  appId: string;
  slug: string; // as the instance listed it: the web player's address
  name: string; // for the host's own messages and window titles
  runtime: 'native' | 'web'; // the live deployment's, from `GetApp`
  surface: 'app' | `widget:${string}`; // 1.2: `widget:<id>`, the Desk (below)
  route: string; // the App's own route; '' for its home
  widget?: { instanceId: string; units: { w: number; h: number } }; // 1.2
}
```

A 1.0 request had `appId` and `route` only; a host reads one without the
other fields as an `app` surface of an App it looks up itself. The host
checks `runtime` again from what it loads, and always runs the live
deployment: the package's first message (`AppPackage`) names its
deployment and build, so no deployment or build is sent.

Answer, after the App started (or failed to), with no time limit on the
host's side; the UI waits up to two minutes:

```ts
| { sessionId: string; presentation?: 'embedded' | 'external' }
| { error: { code: string; message?: string } }
```

- `sessionId` names one session for its whole life. Opening an App that
  runs answers its session's id (open is idempotent); a new session gets
  an id the host has never answered before, so never the id of a session
  that ended. The UI matches `apps.closed` and late answers by id, and
  would end the wrong session if an id came back.
- `presentation: 'embedded'` (the default, and 1.0's only answer): the UI
  shows the session in its own view with `apps.attach`. `'external'`: the
  host shows it itself, in a window of its own or the browser, and the UI
  says so with **Show again** (another `apps.open`) and **Close**.
- `error.code` is one of the codes below, or one a later minor adds; the UI
  shows a general failure for a code it does not know, and the message only
  in logs. Errors go in the answer because NSH's `host.call` passes only a
  message, under one fixed code, when a handler throws.

| Code                   | When                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `not_found`            | The instance has no such App for the signed-in user.                                                   |
| `not_deployed`         | The App has no live deployment.                                                                        |
| `unsupported_runtime`  | The host cannot show this runtime (a web App on a host without a web view). The UI offers the browser. |
| `package_unavailable`  | The signed package did not arrive: the instance failed or the network broke off.                       |
| `untrusted_package`    | The package failed verification: a bad signature, a revoked key.                                       |
| `incompatible_package` | The package needs a newer host (NSH release, App compatibility version) or is older than it runs.      |
| `too_many`             | The host runs as many App sessions as it allows (the macOS shell runs 12).                             |

There is no "grant needed" error. Native capability grants are not a
condition of opening: the host grants NSH what the live deployment
declares and the user granted (`frontend.nativeGrants` from `GetApp`), and
an App calling an ungranted capability gets `ERR_ACCESS_DENIED` from NSH
(`docs/app-native-runtime.md`, Granting and Delivery).

`apps.attach` shows a running session in a view the UI renders: the native
component the host registers as `HatchAppSurface`
(`APP_SURFACE_COMPONENT`, NSH `nativeComponent`; Swift
`NshAppView.register(component:)`, Java `NshView.registerComponent`, the
desktop `ComponentFactory`), with one prop, `viewId`, a random id per view.
Request `{ sessionId: string; viewId: string }`, sent once the view is laid
out; answer `{ attached: boolean }`. The host moves the session's view into
that component (and out of any view it showed in before), as the A25
spike's component factory does. When the component goes away (another App
shows, the pane switches between wide and narrow), the host only removes
the session's view from it; the session keeps running, and the UI attaches
it again to the next view. Leaving the Apps section does not remove the
component: the section stays mounted and hidden, the session's view stays
in it, hidden with it, and returning to the section shows it again with no
new `apps.attach`. `attached: false`
means the session has ended: the UI shows the App as closed and opens it
again when the user asks. An answer without `attached` (a 1.0 host's,
`null` included) reads as attached. A failed call (a timeout, a refusal)
says nothing of the session: the UI keeps it, says it cannot show the App
here, and offers to try again (a new view and `apps.attach`) or to close
it. Without `apps.attach` every session is
`external`. A host that answers the call before its component got its
`viewId` keeps the request until it does. Where no host registered the
component (`nsh run`), NSH renders an empty view.

`apps.close` ends a session: `{ sessionId: string }`, answer ignored.
Closing a session that has ended changes nothing. The UI closes a session
when the user closes the App, when an open it no longer waits for
answers late (the user closed the App meanwhile), and every session it
opened when the user signs out or the host switches user or instance.
An open for an App goes out only once the UI's earlier `apps.open` and
`apps.close` calls for that App, and the closes it sent for their
answers, have settled. A host may therefore answer an open with the
session it runs, and the UI never ends that session with a close it sent
before.

The UI listens for `hatch.host.apps.closed` before its first `apps.open`.

The dev harness (`app/dev/mock-host.tsx`) opens an App's page on the
instance in the browser and answers an `external` session per App, with a
new id for every session it starts. Its `apps.attach` takes only widget
sessions, which it draws as stand-ins that start, take units and refresh
(`widgets`). It never sends `apps.closed` or `apps.navigate`: the NSH tests
(`app/apps.test.tsx`, `app/desk.test.tsx`) play those.

##### Desk widgets (1.2, capability `widgets`)

The Desk runs each `native` widget of the dashboard on show as an App
session of its own: `apps.open` with `surface: 'widget:<id>'` (the
widget's id in the App's manifest), `route: ''` and
`widget: { instanceId, units }`. `instanceId` is the Desk placement, so a
widget placed twice runs twice; `units` is its footprint on the grid at
the width on show (12 columns on a desktop pane, 8 on a tablet's, 4 on a
phone's; up to 100 rows). The UI asks only a host that lists `widgets`
(and `apps.attach`), and expects `presentation: 'embedded'`: it closes a
session answered `external` and shows the widget as not shown here.

The host starts the App's package with `host.params.surface` set to the
surface and `host.params.units` to the units
(`docs/app-native-runtime.md`, Widgets), and:

- counts widget sessions apart from App sessions: they never make an
  `apps.open` for an App fail with `too_many`, and an App's session and its
  widgets' sessions are separate engines;
- shows the session in the `HatchAppSurface` inside the widget's card
  (`apps.attach`, as for Apps);
- on the post `hatch.host.widgets.units` `{ sessionId, units }` (the card
  now spans other units) sends the engine `hatch.widget.units` `{ w, h }`;
- on the post `hatch.host.widgets.refresh` `{ sessionId, requestId }` sends
  the engine `hatch.widget.refresh` `{ requestId }`;
- reports what the widget says with the events below: `widgets.started`
  when its entry module ran, `widgets.refreshable` for its
  `hatch.widget.refreshable` and `widgets.refreshed` for its
  `hatch.widget.refreshed`;
- ends it with `apps.close`, and reports an end of its own with
  `apps.closed`, as for Apps.

The UI's rules, which the host can rely on:

- Widget sessions run only while the Desk is on screen. The UI closes them
  1.5 seconds after the Desk leaves the screen or the app goes to the
  background (a quick look elsewhere keeps them), when another dashboard
  shows, and all of them at sign-out; it opens them again when the Desk is
  back.
- A widget that has not sent `widgets.started` 30 seconds after its open
  answer is closed and shown as not starting in time. A refresh with no
  `widgets.refreshed` within 30 seconds stops being waited for. The UI
  sends one refresh per widget at a time, and only to a started widget
  that said it refreshes.
- The UI sends `widgets.units` once per change of a running widget's units
  (the pane crossed a breakpoint).
- Events that come before the open answer naming their session still
  count: the UI keeps them until the answer comes.
- A widget the host ended (`apps.closed`) shows why, and runs again when
  the user asks.

An App session (an App or a widget) may ask to open an App with
`hatch.nav.open`; the host passes it on as the event `apps.navigate`
`{ sessionId, slug, route }` (1.2). The UI opens the App in its Apps
section at that route; an App that runs already is only shown, where it is
(the contract has no call to move a running session to a route), and one
that runs in a window of its own is opened again so the host brings that
window to the front, as **Show again** does. A pinned App opens the same
way.

`web` widgets need no host support. The UI shows each in an NSH
`WebView` of its own in the card, signed in with a handoff
(`AuthService.CreateHandoff`): the view loads a page on the instance's
origin that POSTs the ticket in a form (never in an address, with a
`same-origin` referrer, as WebKit sends `Origin: null` under
`no-referrer`), waits for the completion page, then loads the instance's
page of that one widget, `/mobile/widget/<dashboard>/<placement>#w=<w>&h=<h>`,
which runs the widget's script as the Web Desk does. The view is
`incognito` and kept from the handoff to the page, so the cookie stays in
it alone; a new view has no cookie, so every view the Desk makes (a widget
shown again, **Try again**) starts with a handoff of its own. The page and the view talk through DOM events of the page's
window: the view sends `hatch:widget-refresh` and `hatch:widget-units`
`{ w, h }` by injected script, and the page reports
`hatch:widget-state` `{ status, refreshable, refreshing }` (and keeps the
latest in `window.hatchWidgetState` for a script that comes later). A view
that lands anywhere else (the sign-in page, when the session ended), or
whose page reports nothing within 30 seconds, shows the failure, and
**Try again** signs in afresh. NSH's `WebView` reports no HTTP status, so
reaching the completion page's address counts as signed in even when the
instance answered there with an error; the widget's page then lands on the
sign-in page, or reports nothing and fails after the 30 seconds. One view per widget lets web and native
widgets share the grid; each handoff signs the view in to the user's own
session and adds none. The built-in `nsh.json` grants
`webview.runtimeOrigin` for this.

The dev harness runs no App engine: it answers widget opens with a
stand-in that shows the surface, the session, its units and how often it
was refreshed, reports `widgets.started` and `widgets.refreshable`, and
logs each widget session it starts and stops, so `nsh run app/dev.tsx`
exercises these rules. Web widgets load the real pages of the signed-in
instance.

#### Push: `hatch.host.push.get`, `push.set`, `push.openSettings`, `push.opened` (1.3)

Capability `push`. Push belongs to the device: the host holds the system
permission, the push token and this device's registration with the
instance (`NotificationService.RegisterDevice`, bound to its native login
session), as the Mobile app does. The UI shows the switch, the system's
answer and this device's name on the instance; which notifications reach
the device is set with routes on the web. Without the capability, the
Notifications settings say that push is not available in this app.

`push.get` (request `null`) and the `push.changed` event answer:

```ts
{
  enabled: boolean;
  permission: 'granted' | 'denied' | 'prompt';
}
```

`enabled` is whether this device receives this instance's pushes, as the
host registered it. `permission` is the system's notification permission;
the UI reads a value it does not know as `prompt`.

`push.set` turns push on or off. Request `{ enabled: boolean }`. Turning it
on may show the system's permission prompt, so the UI waits up to two
minutes. The answer is the new state, or:

```ts
{ error: { code: string; message?: string } }
```

- `permission_denied`: the user refused notifications, and only the system
  settings turn them on. The UI offers them with `push.openSettings`.
- `registration_failed`: the instance refused the device, or the system
  gave no token.
- `unavailable`: this build or device cannot receive pushes.

A code the UI does not know shows a general failure. `push.openSettings`
(request `null`) shows the system's notification settings for the app and
answers `{ opened: boolean }`.

Once push is on, the UI reads the device the instance registered for this
token's session (`NotificationService.GetCurrentDevice`) and renames it with
`UpdateDestination`, as the phone does. A device that is not registered yet,
or that the instance turned off, is said under the switch.

When the user opens a push from the instance the host is signed in to,
the host sends the `push.opened` event with `{ notificationId: string }`.
It switches the session first (`session.changed`) when the push came from
another account it holds. The UI selects Notifications and shows that
notification's detail on top of the page the section showed, so back
returns there. A push that launched the app is sent once the UI is up:
the event waits until the UI listens, which it does as soon as it is
signed in, before the Notifications section has ever shown. A
notification deleted meanwhile shows as gone.

The mock host (`app/dev/mock-host.tsx`) keeps push in memory: on after a
`set`, which grants the permission, and never opening settings. To play
an opened push, run `pnpm platform-ui:push-opened <notification id>`
before starting the harness (or while `nsh run` reloads it). The harness
sends `push.opened` for it if it starts within the next minute, as for a
push that launched the app. `pnpm platform-ui:push-opened --clear` forgets
it.

### Events

| Event                                  | Payload                                                                                                                                                                                                        |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hatch.host.session.changed`           | The `session.get` answer: a new token for the same user keeps the screens; another user or instance rebuilds them; `null` signs out.                                                                           |
| `hatch.host.apps.closed`               | `{ sessionId: string; reason: string }`: a session ended. `reason` is `closed`, `crashed`, `evicted` (the host stopped it to run another) or `signed_out`; the UI reads a reason it does not know as `closed`. |
| `hatch.host.apps.navigate` (1.2)       | `{ sessionId: string; slug: string; route: string }`: an App session asked to open the App `slug` at `route` (`hatch.nav.open`).                                                                               |
| `hatch.host.widgets.started` (1.2)     | `{ sessionId: string }`: the widget's entry module ran.                                                                                                                                                        |
| `hatch.host.widgets.refreshable` (1.2) | `{ sessionId: string; supported: boolean }`: the widget said whether it refreshes.                                                                                                                             |
| `hatch.host.widgets.refreshed` (1.2)   | `{ sessionId: string; requestId: string; ok: boolean }`: the widget finished the refresh `requestId`.                                                                                                          |
| `hatch.host.push.changed` (1.3)        | The `push.get` answer: push turned on or off, or the system's permission changed outside the UI.                                                                                                               |
| `hatch.host.push.opened` (1.3)         | `{ notificationId: string }`: the user opened this notification's push; the UI shows its detail.                                                                                                               |

### Library calls

`@hatch/ui` makes some host calls of its own (`docs/app-native-runtime.md`).
The grant includes them, and a host may refuse them: the library then keeps
its own theme, title and route.

- `hatch.theme.get`
- `hatch.nav.setTitle`
- `hatch.nav.setRoute`
- `hatch.nav.open`

## What the UI does with the instance

The UI sends `Authorization: Bearer <token>` to the session's origin. The
built-in `nsh.json` declares `network.hosts: ["*"]` because the origin is
known only at run time; the host may narrow it to the signed-in origin.

- Connect JSON at `/api/rpc` (with `connect-protocol-version: 1`):
  `AgentService.ListSessions` (paged with `limit` and `cursor`, with each
  chat's `activity`), `GetSession`, `CreateSession`, `RenameSession`,
  `DeleteSession`, `GetModelCatalog`, `AppService.ListApps` (every App at
  once: the method has no paging, so the list does not page) and `GetApp`
  (an App's frontend runtime, read when it opens).
- For the Desk: `DashboardService.ListDashboards`, `GetDashboard` (the
  widgets and their layout at each breakpoint) and `UpdateDashboard` (only
  `autoRefreshSeconds`), `PinService.ListPins`, `PinApp` (with `ifAbsent`)
  and `UnpinApp`, and `AuthService.CreateHandoff` for each web widget's
  view. These are the RPCs `hatch dashboard` and `hatch pin` use.
- App icons from the authenticated icon route `ListApps` names
  (`/api/app/<id>/icon?v=<key>&size=64`), shown as `data:` URLs because an
  image URL cannot carry the token.
- Notifications, as the Mobile app reads them: `NotificationService.
  ListNotifications` (`order: activity`, paged by cursor; a reload reads
  every page loaded again), `GetNotification`, `ListNotificationRevisions`,
  `GetNotificationReadState`, `MarkNotificationsRead` (through the newest
  notification shown, at the activity time it was shown with),
  `RespondToNotification` (with the round shown and `via: desktop` on a
  desktop, `mobile` on a phone or tablet; an instance from before `desktop`
  refuses it, and the answer is sent again as `mobile`),
  `DeleteNotification`, `GetCurrentDevice` and `UpdateDestination`.
- The platform events (`GET /api/events`, server-sent events): a `resync`
  when the stream connects, then `notification.*` events by id. They keep
  the stream, the unread count and an open notification current, and the
  UI connects again after a failure, waiting longer each time.
- The run routes under `/api/agent/*`, which the Mobile app also uses:
  start a run, cancel it, answer a question, upload attachments, and follow
  the event stream (`GET /api/agent/runs/:id/events?after=<seq>`), which
  resumes after the last sequence number when the connection breaks.

Unread state is per device. The UI stores in NSH storage when each chat
was last opened on this device, keyed by origin and user. A chat is unread
when it changed after that time and is not open. The first run stores a
baseline, so a fresh install shows nothing as unread.

## Navigation

The sections, Desk (the first, shown at start), Agent, Apps and
Notifications, are an `AppShell`: a sidebar on wide panes,
iOS's floating tab bar and Android's navigation bar on phones, tabs at the
top in a narrow desktop window. Each section is one `ListDetailPage`: the
list and the open chat or App side by side on wide windows, and a pushed
page on narrow ones. Each platform's look comes from `@hatch/ui`. Row
actions are a context menu on desktop and web, and swipe actions on iOS
and Android. The Apps list follows the Mobile app's: archived Apps left
out, by name, searchable, an App without a live deployment marked
(building, deploy failed, not deployed) and opening to say so; a running
App's row shows a status dot and can be closed.

The Desk follows the Web Desk and the Mobile home: a greeting and the
date, the widgets of one dashboard at a time on the grid of the width on
show (the first pinned dashboard unless the user picked another), moved up
into the rows left empty as the Web's grid does (a stored layout keeps the
rows of widgets it no longer shows), page
dots and a switcher between dashboards, a refresh of every widget and the
dashboard's automatic refresh interval (the presets the Web offers), and
the pinned Apps, which open in the Apps section (at their route, unless
the App runs already: it is shown where it is) and can be unpinned or
added (the Apps offered to pin show once both the Apps and the pins are
read, as only then is it known which are pinned). Making dashboards, adding and removing widgets and
moving them stay on the Web Desk (or `hatch dashboard`): the Desk here
shows what they made.

Notifications follow the Mobile app's stream: oldest at the top, opening at
the newest, with day dividers, the unread ones marked below a divider with
a jump back to them, quiet low-priority ones grouped, recalled ones as a
line, and ones an edit moved marked where they were. Cards and Markdown are
drawn by `@hatch/ui`'s `ContentTree`, and a reply form below the content by
its `ReplyCard`, from the same shared modules the Web and the phone use. The
newest shown for a moment marks the stream read on every device, and the
section's entry shows the unread count. A notification opens its detail
(states, answer, link, summary, source and deliveries), its versions, and
the section's settings (push, above) on a stack. A link to an App on the
instance (`hatch://app/<slug>#route`, or its address on the instance) opens
it in the Apps section at its route, as a pinned App does (one that runs
already is shown where it is); on a host without Apps it opens the App's
page on the instance. A link to a notification opens its detail. A `hatch:` link naming another instance opens that instance's web
page with `url.open`: the platform UI signs in to one instance and cannot
switch to another, where the phone app opens it in the app. Other links open
with `url.open` as chat links do, and scripts and the sign-in handoff never
open.

## Known gaps

`@hatch/ui` has English strings of its own that the platform UI cannot
translate yet:

- `Back` in `Page` and `ListDetailPage`;
- `Nothing selected` in the empty `ListDetailPage` detail;
- `Close` on the desktop `Dialog`;
- `Cancel` in `AlertDialog` and the iOS `Dialog` sheet header;
- `Search` in `Select`.

These need a library-wide way to pass labels or a locale; they are listed
here rather than patched one at a time.

Not in this slice:

- signing in inside the UI (hosts sign in natively);
- the pending tray (edit, steer, send now);
- answering an environment-value request (shown as a notice);
- retry;
- choosing a model other than the default;
- settings;
- editing dashboards and their layout (on the Web, or `hatch dashboard`);
- contracts 1.2 and 1.3 in a real host: only the dev harness's mock host plays them
  (the Expo and Tauri apps will not host the platform UI; the new desktop,
  iOS and Android shells will);
- web widgets in Android's web view (checked in iOS's and macOS's);
- an App's details and management (deployments, grants, data), and
  reloading a running App.
