# Platform UI and its host

`packages/hatch-platform-ui` (`@hatch/platform-ui`) is the Hatch platform UI
written in NSH TSX with `@hatch/ui`. A native app (the desktop, iOS and
Android shells) embeds it as a built-in bundle and answers the `hatch.host.*`
calls below; the UI talks to the instance itself, as the Mobile app does.
Signed in, it shows the instance's Desk, Agent, Apps, Notifications and
Me. Signed out, a host that has one runs it as the instance picker: the
user adds an instance, signs in to it and switches between instances
(see "The instance picker").

The desktop host for macOS and Windows is `clients/desktop` (Rust, NSH
0.12.0; its README). It serves the picker, device sign-in and sign-out, the
session check, `url.open`, `theme.changed`, `language.changed` and
`instances.choose`, answers `@hatch/ui`'s own `hatch.theme.get` and
`hatch.nav.*` on every engine (as iOS does), and runs the instance's
package, Apps, the Desk's widgets, `links` and `downloads`. It lists what it serves in `hello`'s capabilities.

This document is the contract for anyone writing a host. The types and
validators are in `app/host/contract.ts`; keep the two in step.

## Layout

| Path                        | What it is                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/main.tsx`              | The built-in bundle: connects to the native host over `hatch.host.*` (`app/host/bridge.ts`).                                                                                    |
| `app/web.tsx`               | The same in a page of the instance, with each screen loaded when it is first shown (`docs/web-ui.md`).                                                                          |
| `app/dev.tsx`               | The dev harness: the same screens with a mock host (`app/dev/`) that keeps instances and signs in to them as a host does.                                                       |
| `app/host/`                 | The contract, the `HostApi` the screens use, the bridge and the attachment picker.                                                                                              |
| `app/core/`                 | Instance access (Connect JSON, run routes, the event stream), chat state, the transcript, Apps and App sessions.                                                                |
| `app/screens/`              | `Root` (host and sign-in state, the sections), `Instances` (the picker), `Desk`, `Agent`, `Chat`, `Apps`, `AppDetails`, `Notifications`, `Me`, `MenuBarSettings`, `Standalone`. |
| `locales/`                  | `en.json` (source) and `zh-CN.json`, loaded with `nsh/i18n`.                                                                                                                    |
| `scripts/prepare.ts`        | Lays the root out for NSH: `@hatch/ui` from `sdk-internal/ui/src`, `nsh.json` and `app/tsconfig.json` (generated, gitignored).                                                  |
| `scripts/dev-sign-in.ts`    | Signs the harness in and writes `app/dev/instance.gen.ts` (gitignored).                                                                                                         |
| `scripts/identity.ts`       | The package's NSH id and the version string that signs its host contract (see "The instance's package").                                                                        |
| `announcement-vectors.json` | Answers of the central server signed with test keys, and what a host makes of each (`docs/central-server-protocol.md`).                                                         |
| `page-vectors.json`         | Addresses of an instance and what each is to a page of it that shows inside the app (see "Pages of the instance"); the UI's tests and every native host read them.              |
| `origin-vectors.json`       | Addresses and the origin each names (or `null`), as `instanceOrigin` writes them; the UI's tests and every native host read them.                                               |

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
password comes only from `HATCH_DEV_PASSWORD`. It is optional: the
harness can sign in itself. The harness reads the file only on its first
start, before it has saved anything: from then on it keeps its instances
and sessions in its own storage, even once the user removed them all, and
`pnpm platform-ui:sign-in --sign-out` (which clears the file) no longer
signs it out. Sign out or remove the instance in the harness instead (Me →
Sign out, or the picker).

```bash
cd packages/hatch-platform-ui && nsh run app/dev.tsx
```

The harness runs on the current platform; add `--target ios` (or `android`)
to run it on a simulator. The UI takes plain `http://` only on loopback, so
on the Android emulator forward the port (`adb reverse tcp:3000 tcp:3000`)
and keep `localhost` as the origin.

The harness plays a host (`app/dev/harness.ts`). It keeps the instances
and their session tokens in the harness's own NSH storage, as a host keeps
them in the Keychain; the first time it takes the instance
`pnpm platform-ui:sign-in` wrote. It starts signed in to the instance it
used last, else as the instance picker, and signs in with the Mobile app's
device client (`hatch-mobile`), whose approval page opens no app
afterwards. To play a new engine (a switch, the picker, a sign-in, a
sign-out, a refused token), it builds the UI again with a new mock host.

Tests:

- `nsh test app/agent.test.tsx` plays a host (`OpenOptions.host.handlers`)
  and a stubbed instance on every look: paging and unread, rename and delete,
  answering a question and following the reply, the message tray (queue,
  edit, steer, send now, cancel, resume), environment values (given or
  declined, kept nowhere), retrying a failed turn, picking a model, and
  contract and sign-out refusals. `test/nsh.test.ts` runs it, and `nsh check` on both entries, from
  Vitest in a fresh copy.
- `test/chat-state.test.ts` follows a run over an event stream the
  instance holds open, which NSH's stubs cannot (they answer a request
  whole): a run waiting on a question sends only heartbeats, and the chat
  stops saying it reconnects once that stream is open; environment values
  typed for a run are forgotten when the run takes them or ends, kept
  through a replay, and not kept for a run the user can no longer see.
- `nsh test app/apps.test.tsx` plays a host that runs Apps: opening an
  App into the host's view and closing it, the host ending a session, the
  host's open errors, a host without Apps, the tab bar on phones, and the
  instance origin and chat links as NSH's own `URL` writes them.
- `nsh test app/desk.test.tsx` plays a host and a stubbed instance:
  native widgets opened at the units of the width on show, started,
  refreshed and stopped as the Desk leaves; a widget the host ended; a host
  without `widgets`; web widgets signing in once; automatic refresh;
  pinned Apps and `apps.navigate`.
- `nsh test app/instances.test.tsx` plays a host whose engine is the
  instance picker: adding an instance the host checks first, signing in
  (the approval page opened in the browser, every way a sign-in ends, a
  cancelled one and a page left, a sign-in page that is not the
  instance's), switching, removing, the rows waiting while the host
  answers, a session that ended, and the way to the picker from a
  signed-out engine. `app/me.test.tsx` covers Switch instance in Me, the
  pages of the instance and the app's menu, and
  `app/dev.test.tsx` the mock host's refusal of an approval page that is
  not the instance's. A step waits until the app is quiet, so none runs
  while a host or an instance holds an answer: `test/instances-state.test.ts`
  holds the picker's answers (an older list read answering last, Remove
  while switching, overlapping removals) and `test/dev-harness.test.ts`
  the instance's (a session approved during a cancel, a cancel during the
  contract check or while the sign-in starts, the seed after the last
  removal), as `test/apps-state.test.ts` does for Apps.
- `nsh test app/standalone.test.tsx` plays the application of one App: the
  sign-in to its instance, the App opened by itself, links, a reload, the
  offer of a newer version, and an App that is archived, gone or out of reach.
- `nsh test app/announcements.test.tsx` plays a host with `announcements`: the strip above
  the picker and above a signed-in engine's sections, the sheet with every
  announcement in the user's language, scrolled to its last link, every kind
  of body the protocol allows, its links, a withdrawal, and a host without
  `announcements`.
- `nsh test app/notifications.test.tsx` plays a host and a stubbed
  instance with its event stream, whose read state counts from a read
  position as `GetNotificationReadState` does: the stream and its unread
  marker (following the read state as an unread one in pages not loaded
  moves to the newest or is deleted, a deletion between the stream's and
  the read state's reads counted once, one before the stream first lists
  anything, two at once and one here while a reload is out, and the jump
  past a first unread one deleted before or while its page loads),
  marking read only while the stream and its newest row show, again after
  a failed mark, and again once the stream shows again after the marks ran
  out, answering inline and on the detail, a draft that
  survives a reload, carries to the detail and back to the stream changed
  there, and an edit that redraws the card, delete (here and elsewhere,
  under a page pushed meanwhile), a detail or history read again that
  failed, versions (paged on only from the first page that gave the
  cursor, kept when read again unchanged or after an answer, read again
  when an edit lands between the two reads, and kept under Try again when
  edits keep landing), App links,
  push settings with and without `hatch.host.push` (a read older than a
  change shown left out, whether it answered or failed, and a failed one
  read again), an opened push before
  and after the section showed, and the phone's tab badge.
- The other `test/*.test.ts` files are unit tests of the contract
  validators, App session state, the transcript, session paging,
  notification reply forms and section state, links and locale parity.

`nsh test --target ios|macos` cannot play a host, so screenshots on a real
host come from `app/dev.tsx` against a local instance.

## Contract version

The UI sends its contract version first; the host answers the range of
majors it serves and the optional calls it implements. The contract is
**major 1, minor 30** (`HOST_CONTRACT_MAJOR`, `HOST_CONTRACT_MINOR`). The
library calls below are not versioned.

A change that breaks a call or a payload takes a new major. A host that
serves no range including the UI's major gets no screens: the UI shows
"Update the app" and makes no other `hatch.host.*` call. A host may serve
two majors while UIs move over.

A minor adds calls, events, fields or values of a field, each under a
capability. The app and an instance's own package are updated apart, so
either side may be the older one:

- **An older host** is told apart by its capabilities, never by a number.
  The UI makes an optional call, and listens for an optional event, only
  when `hello` lists the capability; without it the screen leaves the
  feature out, as each section below says. A minor that adds a call name
  also adds it to the grant, so a host built before it refuses the newer
  package at check 5 ("Verifying it") and keeps its cached package if that
  still passes, else its built-in copy, until it is updated. A minor that
  adds only an event, a field or a value changes no grant: the older host
  runs the newer package.
- **An older UI** is told apart by its minor. Each host reads it from
  `contract.minor` in `hello` and keeps it while that engine runs
  (`uiMinor` in the iOS and Android hosts, `ui_minor` in the desktop's), and
  a package names it before it runs (`hostapi.<major>.<minor>` in its
  version). No released UI is older than minor 11, so no host holds
  anything back today, and a UI that names an older minor is served as one
  of minor 11. Minor 13 needs no gate: an older UI ignores `hello`'s
  `language` and shows its general failure for `page_refused`. Minor 15 needs
  none: only the application of one App is sent `settings`, and that always runs
  its built-in UI. Minor 19 needs none: from an older UI a close is never the
  user's, so what the App plays goes on. Minor 25 needs none: a UI older than it
  never says which App is shown, so the bars around an App keep the user's
  theme. Minor 27 needs none: an older UI makes neither of its calls. Minor 30
  needs none: an older UI never says that an App is beside a screen, so the App
  names the browser's tab, as before.

The first minor after a release adds its own gate in the same change: the
host sends the new event only to a UI whose minor knows it (an older UI
never listens, so the event would only wait in its engine), and leaves out,
or greys, what only that UI could do. Test it in every host with a `hello`
of the minor before and of the new one.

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
{ contract: { major: 1, minor: 30 }, ui: '0.1.0' }
```

Answer:

```ts
{
  contract: { min: number; max: number }; // integers, 1 <= min <= max
  host: { name: string; version: string; platform: string };
  capabilities: string[]; // optional calls, without the `hatch.host.` prefix
  language?: string | null; // since minor 13
  // Only in the application of one App (see "The application of one App").
  app?: { origin: string; id: string; slug: string; name: string };
}
```

`language` is the last value the UI posted with `language.changed`, which the
host keeps on the device across engines and launches (`null`: none, so the
device's). It forgets it once no saved instance is signed in (the last one
signed out of, removed or expired), so one account's choice does not outlast
it; the UI does not clear it at sign-out. The UI shows it at once, in the
picker too, and then goes by what the instance says. A host that keeps none
leaves the field out, and the UI starts in the device's language. A language
the UI does not have reads as `null`.

Capability names the UI does not know are ignored. An invalid answer or a
range without 1 stops the UI.

#### `hatch.host.session.get`

The instance and the signed-in user. Request: `null`. Answer:

```ts
{
  origin: string; // https://host[:port], no path (see below)
  // A Better Auth session token, sent as Authorization: Bearer;
  // printable ASCII, at most 8 KiB. `null` (minor 21) in a page of the
  // instance, where the browser sends the session's cookie.
  token: string | null;
  user: { id: string; name: string; email: string | null };
} | null // null while signed out
```

With `token: null` the UI sends its requests without an `Authorization`
header and with the browser's cookies for its own origin
(`credentials: 'same-origin'`), so only a host whose page is of the
instance's origin may answer it.

The UI keeps the token in memory only, never in storage. It sends no
request while signed out. It writes the origin as the URL standard writes
an origin (`new URL(origin).origin`: lower case, no default port, an IPv4
address in dotted decimal, an IPv6 address compressed), so `https://127.1`
and `https://127.0.0.1` are one instance, and compares every other origin
(a response's, a link's) written the same way. A host writes origins the
same way: `origin-vectors.json` holds the cases both must agree on. Every
request carries the token, so the origin must be HTTPS; plain `http://` is
taken only for `localhost`, `127.0.0.1` and `[::1]`, which never leave the
device. The desktop app takes it there, the Mobile and iOS apps only in
development builds, and all refuse `http://` on a LAN address. Any other
`http://` origin is an invalid answer.

#### `hatch.host.session.expired` (post)

A request of the UI was refused the token (HTTP 401). Payload:
`{ origin: string; token: string | null }`, the refused pair, posted once for the
requests that fail together, and again when the token is refused later. With
`token: null` it is posted for every refusal: nothing tells one session from the
next.
`origin` is the normalized origin (see `session.get`), which may be
spelled differently from the one the host sent: a host matches the post by
`token`, the session's own secret, and compares origins only after
normalizing its own the same way (for example Rust's `url` crate,
`Url::origin().ascii_serialization()`). With `token: null` the pair names no
session: the host asks who is signed in now, once at a time.

**Only the instance ends a session.** A 401 alone does not: an App's backend
may answer Connect's `unauthenticated` for a reason of its own, which the
instance passes on as it is, and a reverse proxy may refuse a request the
instance never saw. So this post, a 401 to an App's call (`hatch.rpc`, its
data, storage and events; also of an App a widget's tap runs without a
window), to an App's open or to a download only makes the host ask `AuthService.GetStatus` with the token, once for those that come
together. The session ended when that answers HTTP 401 with
`"code": "unauthenticated"` in its JSON body, and the token is still the
instance's saved one. Any other answer (a 401 without that code, a 5xx) and
no answer keep it. An App still gets the refusal its call had, without
waiting for the check. In the same way an App counts as gone only when the
platform's answer says `not_found` in its body, not by a bare 404.

Once the session ended, a host
marks the instance's session as ended, ends the engine's App sessions
(`apps.closed`, `signed_out`), stops the engine and starts the picker,
which asks the user to sign in again (`expired` in `instances.list`).

The UI learns that a session ended only when one of its requests is
refused, so a session revoked elsewhere (signed out on the Web, removed by
an administrator) can go unnoticed on a screen that sends nothing. A host
therefore checks the session when the app comes back to the foreground:
it asks `AuthService.GetStatus` with the token, as above. While the token
stays the same, the UI asks again after 30 seconds for what it follows (the
notifications, a run of a chat). The desktop, iOS and
Android shells (10.3 to 10.5) must do this; it needs no UI change. The
mock host does not: it has no foreground of its own to come back to.

### Optional

#### `hatch.host.url.open` (capability `url.open`)

Request: `{ url: string; mode: 'browser' | 'inApp' | 'download' }`
(`download`: see "Downloads"). Answer: `{ opened: boolean }`. Without the capability, the UI opens links with NSH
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
  surface: 'app' | `widget:${string}`; // `widget:<id>`: the Desk (below)
  route: string; // the App's own route; '' for its home
  reserved?: string[]; // since minor 28: the chords the App keeps (below)
  home?: true; // with route '', on `apps.route`: home also for an App that runs
  // with a widget; `dashboardId` with a `web` one, on `widgets.web`
  widget?: {
    instanceId: string;
    units: { w: number; h: number };
    dashboardId?: string;
  };
}
```

`reserved` lists the keyboard chords the live deployment keeps for itself
(`keyboard.reserve` of its manifest, `mod+k` for example), when it names any.
An App on screen has the keyboard, so the UI's own shortcuts that work
everywhere (`UI_CHORDS`: `mod+k`, its search) do not reach the UI. A host that
can gives the UI a press of one of these instead of the App, unless `reserved`
has it: the web page host does, as a press on the App's view. The apps do not
yet: there the shortcut works while the UI has the keyboard. A host that does
not know the field ignores it. An open that finds the App running replaces the
list, also with none: the UI opens a widget of the Desk again when a deployment
changes it.

The host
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
- `presentation: 'embedded'` (the default): the UI
  shows the session in its own view with `apps.attach`. `'external'`: the
  host shows it itself, in a window of its own or the browser, and the UI
  says so with **Show again** (another `apps.open`) and **Close**.
- `error.code` is one of the codes below, or one a later minor adds; the UI
  shows a general failure for a code it does not know, and the message only
  in logs. Errors go in the answer because NSH's `host.call` passes only a
  message, under one fixed code, when a handler throws.

| Code                   | When                                                                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not_found`            | The instance has no such App for the signed-in user.                                                                                                                                      |
| `not_deployed`         | The App has no live deployment.                                                                                                                                                           |
| `unsupported_runtime`  | The host cannot show this runtime (a web App on a host without a web view). The UI offers the browser.                                                                                    |
| `package_unavailable`  | The signed package did not arrive: the instance failed or the network broke off.                                                                                                          |
| `untrusted_package`    | The package failed verification: a bad signature, a revoked key.                                                                                                                          |
| `incompatible_package` | The package needs a newer host (NSH release, App compatibility version), is older than it runs, or is larger than the host takes (Android and desktop: 64 MiB).                           |
| `page_refused`         | A `web` App or a page was led to one the host may not show before its own came, such as the sign-in page of a proxy in front of the instance (since minor 13). The UI offers the browser. |
| `too_many`             | The host runs as many sessions of the kind asked for as it allows: widgets (12 on iOS and Android). An App past the limit ends another instead (`evicted`).                               |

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
Request `{ sessionId: string; viewId: string; beside?: true }`, sent once the
view is laid out; answer `{ attached: boolean }`. `beside` (since minor 30)
says that the view is beside a screen, such as a chat: the title of the
browser's tab then stays with the screen instead of going to the App. Only the
page host reads it; the other hosts have no such title and ignore it. The host moves the session's view into
that component (and out of any view it showed in before), as the A25
spike's component factory does. When the component goes away (another App
shows, the pane switches between wide and narrow), the host only removes
the session's view from it; the session keeps running, and the UI attaches
it again to the next view. Leaving the Apps section does not remove the
component: the section stays mounted and hidden, the session's view stays
in it, hidden with it, and returning to the section shows it again with no
new `apps.attach`. `attached: false`
means the session has ended: the UI shows the App as closed and opens it
again when the user asks. A failed call (a timeout, a refusal)
says nothing of the session: the UI keeps it, says it cannot show the App
here, and offers to try again (a new view and `apps.attach`) or to close
it. Without `apps.attach` every session is
`external`. A host that answers the call before its component got its
`viewId` keeps the request until it does. Where no host registered the
component (`nsh run`), NSH renders an empty view.

`apps.close` ends a session: `{ sessionId: string; byUser?: true }`, answer
ignored. `byUser`, since minor 19, says that the user closed the App: what it
plays then stops too ([Sound and video](media.md)). The UI leaves it out for
every other close, as when it starts the App again on another page.
Closing a session that has ended changes nothing, but for one: when the user
gives up on an App that is about to start again, the UI closes the session it
ran before once more, with `byUser`, since the App has no other yet. The UI
closes a session
when the user closes the App, when an open it no longer waits for
answers late (the user closed the App meanwhile), and every session it
opened when the user signs out or the host switches user. (A switch of
instance stops the engine: see "One instance per engine".)
An open for an App goes out only once the UI's earlier `apps.open` and
`apps.close` calls for that App, and the closes it sent for their
answers, have settled. A host may therefore answer an open with the
session it runs, and the UI never ends that session with a close it sent
before.

The UI listens for `hatch.host.apps.closed` before its first `apps.open`.

#### Pages of the instance: `apps.open` with `surface: 'page'`

Capability `pages`. Some pages only the web has, such as the one that adds a
passkey. A host that lists `pages` (with `apps.attach`) shows them inside the
app, signed in as the user, in a web view it opens with a sign-in handoff of
its own, as it opens a `web` App (`docs/browser-handoffs.md`: the ticket goes
in a form post, never in an address or a log). Request:

```ts
{
  surface: 'page';
  path: string;
} // '/passkeys/add'
```

The answer, `apps.attach`, `apps.close` and `apps.closed` are an App
session's. Each open is a session of its own with a new id, even for a path
that shows already. It counts toward the App limit and ends after the
background minutes as an App does; a page past the limit ends the App shown
least recently, so the App the user came from, on screen last, is the last to
go. The error codes are an App's: `not_found` for a path the rule below
refuses or the instance answers with 404 (an unknown App's management page
is no such answer: the web says so itself), `package_unavailable` when the page did not arrive (no handoff, no
network, an instance's failure, a minute without it), `unsupported_runtime`
where this device's web view cannot show it: the UI then opens the browser.

**What a page may be.** One rule decides, in the UI
(`packages/hatch-platform-ui/app/core/pages.ts`) and in every host
(`InstancePages`), for the first path and for every address the view goes to
after. `packages/hatch-platform-ui/page-vectors.json` holds the cases all of
them must pass. An address is read as the instance's routes match it:
backslashes as slashes, dot segments resolved, empty segments dropped, then
each segment's ASCII escapes decoded once, fixed words in any letter case. An
address whose structure would change by decoding it hides its path and is
refused: one with an escaped slash, backslash or percent sign (`%2f`, `%5c`,
`%25`), or with a `.` or `..` segment written with an escape (`%2e%2e`). The
browser and the routes read those each in their own way, and no page has one.

| Place       | Addresses                                                                                                                                                                                                                                                                                                                                        | The view                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `page`      | any page not below: `/passkeys/add`, a page of the settings, of an App's management or of its tasks that the UI does not have                                                                                                                                                                                                                    | shows it, in place, a link to a new window too                         |
| `screen`    | what the UI shows itself: `/`, `/dashboard…`, `/dashboards`, `/apps`, `/app/<slug>` and its `/embed`, `/app/<slug>/manage` (with its fragment), `/app/<slug>/tasks…` (`/runs` with `task`), `/executions`, `/settings` and the pages of it the UI has (`SETTINGS_PAGES`), `/agent` (with `prompt` and `appId`), `/agent/<id>`, `/notifications…` | leaves it as a `hatch:` link (`link.open`), and the UI closes the page |
| `signIn`    | `/login`                                                                                                                                                                                                                                                                                                                                         | its session ended: `apps.closed` with `closed`                         |
| `download`  | `/api/app/<id>/download`, `/api/agent/attachments/<id>`                                                                                                                                                                                                                                                                                          | saves it, as a web App's                                               |
| `refused`   | `/api`, `/cli`, `/mobile`, every first segment that starts with `.` or `_`, an App's other paths, ids no route takes, an address that hides its path                                                                                                                                                                                             | stays where it was                                                     |
| `elsewhere` | another origin                                                                                                                                                                                                                                                                                                                                   | opens the system browser when the user follows it                      |

- An App never runs in a page's view, not in a frame either
  (`/app/<slug>/embed/…`, and its web build's files under
  `/api/app/<id>/app/…`; an address that hides its path counts as one when it
  reads so at any depth of its escapes): the view holds the user's session on
  the platform, and an App keeps its own surface and cookie store. The
  vectors' `frames` are the hosts' cases for it.
- The rule follows the UI's screens. Once the UI has a screen for a page, the
  page becomes `screen` in the UI's rule and in every host's in one change:
  else an app would show the web's version beside its own, and an address would
  open one or the other by where it was pressed.
- `apps.open` takes a path of at most 4,096 characters that starts with one
  slash and holds no backslash, white space or control character, and only
  one whose place is `page`.
- Opening a page never changes anything: no page the rule allows acts on its
  address alone. A later page that would must be refused here.
- The link of `/agent` keeps the address's `prompt` and `appId`, that of an
  App's runs its `task`, and nothing else of the query: a link names another
  instance there (`instance`). Where no link can carry an `/agent`'s words, an
  App's part or a `task`, as too long, the place is `page`: every host's
  parser takes each link the rule makes, so an address the user follows never
  ends in nothing. In an App's own view, which shows no page, such an address
  opens the browser.
- Storage is as a `web` App's: in a store of the view's own, cleared when
  the session ends.

**The user agent.** The host adds `HatchPage/1` to the user agent of a
page's view, and of no App's. The web then draws the page alone
(`src/components/page-host/`): no menu bar, dock, tab bar or window buttons,
and no arrow back to a place the UI has a screen for. The token picks a
layout and nothing else: no server code reads it, and no permission follows
from it.

**In the UI** a page takes the place of the sections, one at a time, under
a bar with the UI's back button, which always leaves it (Android's system
back goes back inside the page first). The UI draws opening, failing and
closing in its own words and theme; a host draws nothing. It opens the
links of chats, notifications and `hatch:` that lead to such a page. A link, a
push or an App that takes the screen closes the page. Leaving a page reads again what it may have changed: the theme (with
`theme.changed`, so the host draws it), the language, the account in Me, the
Apps and the App's details. A host that follows the platform events (the
desktop's) draws a theme picked on the page at once, around it too. An App a link names that is not in the list is
looked for once more in a new one before the UI says it is not found.

**When the session ends.** The handoff signs the view in with the app's own
session, so signing out ends both, and the instance's refusal reaches the
app as any 401 does. Changing the password on the page ends every session
but a new one the view gets: the page goes on, and the app is signed out. (That
new session stays in the account's list of sessions until it expires or the
user signs it out there: the view's cookies go with the page.)
The UI therefore reads the user once whenever a page closes or is left, so
that the way to the sign-in starts then and not at the next poll. It says
that the user was signed out, not that a page closed.

**What a page cannot do on a phone.** Add a passkey: the web says to open
Hatch in a supported browser (existing ones can be renamed and deleted).
Open a window: the Tailscale sign-in shows its link instead, which
opens the browser. Choosing files works; on Android the host hands the page
only the files the user picked in the system's picker, and the page counts as
shown while that picker, an app of its own, is open. A page's script gets no
camera or microphone; on iOS the picker itself can take a photo.

The dev harness (`app/dev/mock-host.tsx`) opens an App's page on the
instance in the browser and answers an `external` session per App, with a
new id for every session it starts. Its `apps.attach` takes only widget
sessions, which it draws as stand-ins that start, take units and refresh
(`widgets`). It lists neither `widgets.web` nor `apps.route`. It sends `apps.closed` only when it signs out (`signed_out`,
for every App and widget session), and never `apps.navigate`: the NSH tests
(`app/apps.test.tsx`, `app/desk.test.tsx`) play those.

The iOS host (`clients/ios`) runs `native` and `web` Apps `embedded`. A
`native` App's package opens in the instance's one NSH trust store, the
one its platform UI package uses, with `Storage` and NSH's caches of the
signed-in account's own; a `web` App gets a web view of its own with a
store nothing keeps (`WKWebsiteDataStore.nonPersistent()`: in memory, one
per view, gone with the view, so a stopped or crashed session leaves
nothing on disk for the next), signed in with a handoff of its own and
kept on the App's page. A runner that ends before its open finished (a
page that crashed as it loaded) never becomes a session: the open answers
`package_unavailable`. The open of a `web` App or a page answers
`page_refused`, at once, when its view is led to a page it may not show before the App's
page is there (a proxy's sign-in page on another site, by a redirect or by
a page of its own), or when the App's page, still loading, goes to one of
the App's own paths and the instance redirects that to such a page. A page
that asks to go straight to a refused place while it loads stays, and the
App opens. What a sign-out moves aside goes in the background after it, or
at the next launch if the app stopped first. It runs 3
sessions on a phone and 6 on a tablet: an open past that ends the one
shown least recently (`evicted`). A session off screen, or with the app in
the background, for the user's background minutes ends with `closed`, as
does a `web` App whose page lands on the sign-in page; a `web` App whose
page process dies ends with `crashed`. A `web` App's `alert`, `confirm` or
`prompt` that waits when the App leaves the UI's screen (another section, a
link, another instance) goes within half a second, and the page gets the
answer of one dismissed, on Android too (there also when the app goes to
the background). So does the system's picker for `<input type="file">` on
iOS: the page gets `cancel` and may open another one. On Android it is an app
of its own and stays, and the App counts as shown while it is open. The host
runs each `native` widget as an engine of its own, with
a 32 MB JS heap (an App's has 96), up to 12 at once (`too_many` past them),
never evicted and never ended by the background minutes: the UI closes them.
An `apps.open` for a `web` App's widget surface answers `unsupported_runtime`;
the UI shows those widgets itself. A widget reports `widgets.started` when it first reads the theme
(`@hatch/ui` does before it draws anything, on every surface), as NSH
tells the host nothing when a module ran. Unlike the web player, where a
widget shares its App's `Storage`, each placement keeps a `Storage` of its
own, so what one placement saves does not show in another. No entry would be
lost if they shared one: NSH 0.12.0 gives the engines of one process that name
the same directory one set of entries (measured on both phones, by
`SharedStorageTests` and `SharedStorageTest`, not on the desktop). The host is not
told when a placement goes, so its `Storage` stays until the instance is
removed, as an App's does. It answers a `native` App's `hatch.nav.open`
with `apps.navigate`. It lists `push` (APNs, with the Notification Service
Extension, `clients/ios/NotificationService`) and
`links` (the `hatch:` scheme, `hatch-next-dev:` in a development build, a
web App's `hatch:` links, and a verified push's link or address on the
instance) to a signed-in engine. A link or push for an instance other than
the one shown switches to it, after asking for a link or for a push whose
signature it could not verify; one for an instance it holds no session for
says so and opens nothing. It keeps one such open, for up to 5 minutes,
until a signed-in engine said `hello`.

The Android host (`clients/android`) also runs `native` and `web` Apps
`embedded`, 3 sessions on a phone and 6 on a tablet (a smallest width of
600 dp, read again when the window changes: unfolding a foldable raises
the limit, and folding it back does not lower it while the engine runs,
so no App ends for it), with the same ends: `evicted`, `closed` after the background
minutes (read when the engine starts and each time the app returns to the
foreground; on that return an overdue session ends before anything
else, so none is told it is visible on its way out), `crashed` when a
web view's page process dies, and `signed_out`. A runner that ends
before its start finished never becomes a session: the open answers
`package_unavailable`. It signs out in the order of "Signing out",
for every account's App data on the instance (as the iOS host and the
Mobile app keep it), so a screen rebuilt meanwhile shows the picker
rather than Apps the sign-out would miss. Like the iOS host, it saves
that a sign-out began before step 3 (moving nothing aside when it
cannot), and its launch ends that sign-out. A
removal that cannot delete all of the instance's files is refused, and
the instance stays listed, signed out, to be removed again. A `native`
App's host calls run on bounded executors of its session's own (short calls, and
`hatch.data.events` long polls apart); a call beyond a queue is answered
`resource_exhausted`. An App's open that applies a newer revocation list
(or drops a root) checks the platform UI that runs at once, as the
periodic check does, or once more after a check under way.
Two limits the iOS host does not have (the platform accepts larger builds): it
takes no App package larger than 64 MiB, so the open of such a build answers
`incompatible_package`, and that build is not downloaded again until the App's
live build changes; and it reads an App's own RPC and data answers up to 32
MiB, failing a longer one. (The desktop host has both too, the second at 16
MiB.)
It keys a `native` App's package on the requested App id, never on the id
the instance answers, and opens it only if the package is signed for that
App (`AppPackages` in `shell-core`). A `web` App's web view gets a WebView
profile of its own (`androidx.webkit` multi-profile), so it shares cookies
and storage with no other view; a WebView without multi-profile support
answers `unsupported_runtime`, and the UI offers the browser. The view
signs in with a handoff of its own (it posts the ticket, as the Mobile
app's web view does) and loads the App's page with `platform=android`.
When the session ends its cookies and storage are cleared, and the
cookies written out at once. Unlike iOS, whose web views keep their data
in memory only, WebView keeps a profile's cookies (the session's among
them) and HTTP cache on disk, in the app's private storage, until they
are cleared. WebView keeps a profile a view used for the rest of the
process, so the profile itself is deleted at the next launch, as soon as
the first screen is up, off the main thread, and a web App open waits
for it. Every profile directory goes then, its HTTP cache too,
including one WebView had not yet recorded (it records a profile some
seconds after making its directory, and would give that directory to the
next profile); WebView starts for that only when such a directory is
there. While a directory cannot be deleted, no web App opens
(`unsupported_runtime`), and the next open tries again. Android's
WebView does not report every navigation to the host: a POST and most
navigations inside a frame reach no `shouldOverrideUrlLoading`. The host
therefore answers every top-level request the navigation rules would not
load with an empty response. It turns off new windows, so a link to a new
window goes through the same rules in place. A frame of another site
follows the page's own CSP. `alert`, `confirm` and `prompt` show only
while the view is on screen and on the App's own page, and are answered
as cancelled otherwise; one on show is answered as cancelled when the
App leaves the screen. A page's permission and location requests are
denied. As on every host, a `hatch:` link the page follows (in place or to a
new window) opens in the app when it leads to a screen or a page of the
instance ("Pages of the instance"), and nothing otherwise; the system never
gets it. So does the plain address of such a page when the user follows it in
place (`/settings`, `/agent/c1`): the App's view shows only the App. A page
that sends itself there (`location.href`) stays where it is.
WebKit reports a link that a script clicks as one the user clicked, so on
iOS and macOS that opens the page too; it only shows it. WebView2 says the
same of anything the page loads within seconds of a click, so on Windows a page
that sends itself there by then opens it in Hatch as well.
No host follows any of these links, or takes an address to the browser, from a
view the user does not see: only a script can have asked, and it would pull
them out of what they do. Such a link is dropped, not kept. "Does not see" is
what a session off screen means on that host. A page of the instance that still
opens is not in the UI yet and may lead on. A `native` App's or widget's
`hatch.nav.open` from off screen is refused too (`not_in_front`); an App may
call it until it was first shown, so one that moves on as it opens still does.
It runs `native` widgets as the iOS host does: an engine of their own each,
with a 32 MB heap, a `Storage` per placement, up to 12 at once apart from
the Apps' limit (`too_many` past them, counting widgets still starting),
never evicted and never ended by the background minutes; `widgets.started`
when a widget first reads the theme; `apps.navigate` for a `native`
App's `hatch.nav.open`; `unsupported_runtime` for a `web` App's widget
surface. It lists `links` (the `hatch:` scheme, `hatch-next-dev:` in a
development build, and a web App's `hatch:` links) to a signed-in engine,
with the iOS host's rules for another instance, one without a session
and the one open kept for up to 5 minutes; a link that relaunches the
app from recent apps opens nothing again. It lists no `push`: the
channel is undecided (Firebase Cloud Messaging needs Google Play
services). A provider plugged in (`PushProvider` in `shell-core`) makes
the host list `push` to a signed-in engine, grant and serve its calls,
drop the device's registration before each sign-out, and send
`push.opened` through the same kept open as a link.

The desktop host (`clients/desktop`) runs `native` and `web` Apps `embedded`,
up to 12 at once, with the same ends: `evicted`, `closed` after the
background minutes off screen, `signed_out` (also when its engine stops for
another: the picker, another instance), and `closed` for a `web` App whose
page lands on the sign-in page or `crashed` for one whose page process dies.
On Windows without the WebView2 runtime it runs `native` Apps only, and a `web`
one answers `unsupported_runtime`. An App past the limit ends another
only once it runs itself, so an open that fails costs no session, and an open
of an App that is still starting waits for that start and answers its session.
A runner that ends before its start finished never becomes a session: the open
answers `package_unavailable`, as it does at once when the instance sends a web
App's view on to a page its policy refuses, and when a start has not finished
within 60 seconds; what the runner made is stopped. A page that asks to go
straight to a refused place while it loads stays, and the App opens.

The desktop host shows pages of the instance as it runs a `web` App,
in a view and a store of their own (macOS: a `WKWebView` that keeps nothing;
Windows: a WebView2 with an InPrivate profile), and lists no `pages` on
Windows without the WebView2 runtime. The page's web is one document that
changes its address by script, which no navigation tells of: the host watches
the view's address, and where the rule refuses the new one it goes back in
the view, or ends the session when there is nothing to go back to. WebKit names
a load, and where a redirect leads it, as the address before the page is there:
only the navigation's own decision answers for those, so a screen opens once.
A file the page downloads is saved as a web App's is. A page gets no camera or
microphone.

It lists `commands`: New Chat opens the Agent section, where a chat
starts, and creates none; Back, Open in Browser and, on macOS, Toggle Sidebar
are the UI's.

The desktop host lists `links` to a signed-in engine: a web App's
`hatch:` links, and those the system hands the app (`hatch-next-dev:` for a
development app). It follows the iOS
host's rules for another instance, one without a session and the one open
kept for up to 5 minutes, with three of its own. A link that launched the
app waits until the launch has read the session. While a dialog about a
link shows, a link that needs another dialog is ignored. `hatch://` alone,
with which the browser's approval page brings the app back, opens nothing
signed out and takes no waiting link's place. When the picker takes an
instance's place, a link still waiting for that instance's engine is
dropped. Windows starts a process of its own for each link; that one hands
the link to the copy that runs with the same data, or becomes that copy when
none does.

A `native` App's package opens in the instance's one NSH trust store, verified
outside the lock that store's writes take. The host asks for an instance's trust
material and applies it one request at a time, across the Apps' opens and the
platform UI's checks: roots carry no sequence, so of two answers under way at
once the older could be applied last and trust a dropped root again. A caller
that waited takes the answer to a request made after it came. The App's engine
gets a 96 MB JS heap, a channel that answers only the App's bridge, and
`Storage` and NSH's caches of the signed-in account's own
(`apps/data/<instance>/accounts/<account>/<App id>` and `.cache` beside them,
the account named by its user id's SHA-256). It takes no package larger than 64
MiB, as Android does: the open answers `incompatible_package` as soon as the
package's description says its size, and that build is not downloaded again. The
builds cached before a new one are deleted only once that one passed, and the
assets of one an engine still runs only at a later open, once it stopped.

It runs `native` widgets as the iOS host does: an engine of their own
each, with a 32 MB heap and a `Storage` per placement
(`accounts/<account>/.widgets/<App id>/<placement>`, beside the Apps' and moved
aside with them at a sign-out), up to 12 at once apart from the Apps' limit
(`too_many` past them, counting widgets still starting), never evicted and never
ended by the background minutes; `widgets.started` when a widget first reads the
theme; `apps.navigate` for a `native` App's or widget's `hatch.nav.open`;
`unsupported_runtime` for a `web` App's widget surface. The widgets a Desk opens
at once share the requests for the trust material, those of one App too. Its
`apps.open` answers `not_found` for a widget surface without a placement of a
plain name and units on the grid.

A `web` App gets a `WKWebView` with a store nothing keeps
(`nonPersistentDataStore`), signs in with a handoff of its own (it POSTs the
ticket) and loads the App's page with `platform=macos`. Its `alert`, `confirm`
and `prompt` are sheets on the window that name the App. They show only from
the App's own page, while a surface shows the App in a window that is not
minimized and has no other sheet (one that other windows cover counts: the
dialog waits there); otherwise, and when the App ends or its view leaves the
UI while one waits, the page gets the answer of one dismissed. A sheet does not keep the app from
quitting. `<input type="file">` opens the system's panel on the window
(several files, or folders, as the page asks), which ends the same way.

On Windows a `web` App gets a WebView2 in an InPrivate profile of its own,
which is deleted when the session ends (what stays of WebView2's files,
because a browser still held them, goes at a later launch), and loads its page
with `platform=windows`. An address that does not load is asked of no one, and
the page or the frame stays as it is. WebView2 shows what an address answers
before the host can look at it, so one of the instance that may be a file
(`/api/app/`) is asked for as a file and never shows. A form sent with
GET counts as a followed link, and so does any address a frame that already
shows something goes to within seconds of a click. An address for another app
opens only when an app registered its scheme for links and it is none of the
system's own (`shell:`, `search-ms:`, every `ms-` one and those Chromium
refuses): Windows would start programs with the rest. A page of
the instance's own address may read the clipboard once the user agreed in
Hatch's own dialog. An Allow holds until the App closes; after a Cancel the page
is refused without a question until the user clicks or taps in it again (or opens
the App anew), since one that reads whenever it gets the keyboard would ask
again as the dialog closes. Cancel has the keyboard in that dialog, and what
is typed, held or clicked in its first half second answers nothing (a finger's
or a pen's press counts as it lifts: in its first second). A page's other permission requests are
denied, but it may save several files. Its `alert`, `confirm` and `prompt` are
dialogs on the window under the same rules as macOS's sheets, but for one: the
window does not close while a dialog shows, so a page that asks without end
keeps Hatch open until the user ends it in the Task Manager. WebView2 opens its
own panel for `<input type="file">`.

A session shows in the `HatchAppSurface` the UI attached it to last; a surface
that goes away only takes its view out of the window, and a session counts as
on screen while a surface shows it that the person can see (a window on
screen, not minimized or covered whole, no hidden view above it; checked as
surfaces change and every second). Windows does not tell whether other apps'
windows cover Hatch's, so there a covered one counts as seen.

On Windows the UI's own sheets, dialogs and toasts are drawn over an App as
elsewhere: the host shows an App's window through a DirectComposition visual in
the UI's own composition, and passes the mouse, touches and the wheel on to it
where the UI's hit test ends at the surface. The mouse's Back button does what
Alt+Left does, over an App too.

On the desktop the Tab key stays among a native App's controls once it is in
the App: NSH tells no host that the last one was passed. On Windows Tab goes
into an App from the UI, F6 and Shift+F6 lead out of a native one, to what
follows it and what comes before it, and a web App hands Tab on. An App with
nothing that takes the keyboard is one stop, which the next Tab leaves.

NSH asks Windows which window is under the mouse for two things, and on Windows
that is the UI's window over an App too: a file dragged from another program
is not dropped in a native App, and what a scroll brings under a resting mouse
has its hover and cursor only once the mouse moves. A native App that F6 left
keeps drawing its focus ring: NSH has no way to tell it.

Screen readers on Windows find an App where it shows: an unseen window stands
in the surface's place, holds a native App's window and answers for a web App's
page.

Signing out keeps the order of "Signing out" below, and moves the Apps' data
aside only once their engines stopped (a stopping NSH engine writes its
storage back): when they have not within 10 seconds, the data stays for the
next launch to delete, and the instance's Apps get new storage, so no sign-in
before that launch meets it. The whole sign-out takes at most about 25
seconds, less than the UI waits: what the engines took shortens the up to 20
seconds the instance has to revoke the session. The list says the instance is signed out
before the Apps' data moves aside, so an app stopped on the way comes back
signed out, and its launch moves aside and deletes what Apps saved for every
instance signed out (one whose session expired keeps it for the next sign-in).
The token stays in the credential store, used by nothing, until the instance
was asked to revoke it: that launch asks for a sign-out that stopped before,
once, and deletes the token whatever the answer.
Removing an instance deletes its Apps' data, packages and caches.

##### Desk widgets (capability `widgets`)

The Desk runs each `native` widget of the dashboard on show as an App
session of its own: `apps.open` with `surface: 'widget:<id>'` (the
widget's id in the App's manifest), `route: ''` and
`widget: { instanceId, units }`. `instanceId` is the Desk placement, so a
widget placed twice runs twice; `units` is its footprint on the grid at
the width on show (12 columns on a desktop pane, 8 on a tablet's, 4 on a
phone's; up to 100 rows). The UI asks only a host that lists `widgets`
(and `apps.attach`), and expects `presentation: 'embedded'`: it closes a
session answered `external` and shows the widget as not shown here.

A host that lists `widgets.web` (minor 21) runs the `web` widgets the same
way: their `widget` also names the dashboard, `dashboardId`, as the instance's
page of one widget (`/mobile/widget/<dashboard>/<placement>`) needs both. A
page host lists it, since a web view inside a page could not be signed in
apart from it.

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
`{ sessionId, slug, route }`. The UI opens the App in its Apps
section at that route. **An App that runs already** is only shown, where it
is and with what the user typed, when the request names no route or the one
its session was opened at; one that runs in a window of its own is then
opened again so the host brings that window to the front, as **Show again**
does. Another route closes the session and opens the App again there, except
on a host that lists `apps.route` (below), whose `apps.open` takes the running
session there, with what the user typed in it. Such a host is asked for every
route, also the one the UI believes the App is at: where the App led its view
to another site, the App's own page takes that one's place at the route, in
the same session. No route with `home: true` is the App's home: a step in a
page's history that leads from one route of the App to its address without
one. The same holds
for an App that is still opening. If an opening fails, **Try again** opens
the App at its home. An App that is not in the list, or has nothing live in
it, is looked for once more in a new one before the UI says so. A pinned
App and a notification's link to an App open the same way.

**Where an App is** (capability `apps.route`, minor 21). The host sends the
event `apps.route` `{ sessionId, route }` whenever the session's App goes to
another route of its own, by a press, a script or the browser's Back: a `web`
App's `location.hash` without the `#`, a `native` App's address after its `#`.
`''` is the App's home, or a route longer than a link may be (2,048
characters). It sends none for a widget's session, nor when `apps.open` took
the session to a route, which the UI knows. In a page the UI writes the route
into the address (`docs/web-ui.md`).

Without `widgets.web`, `web` widgets need no host support. The UI shows each in an NSH
`WebView` of its own in the card, signed in with a handoff
(`AuthService.CreateHandoff`): the view loads a page on the instance's
origin that POSTs the ticket in a form (never in an address, with a
`same-origin` referrer, as WebKit sends `Origin: null` under
`no-referrer`) once that page has loaded (Android's WebView reports no
load for a page whose navigation began while the one before it was
loading), waits for the completion page, then loads the instance's
page of that one widget, `/mobile/widget/<dashboard>/<placement>#w=<w>&h=<h>`,
which runs the widget's script as the Web Desk does. The view is
`incognito` and kept from the handoff to the page, so the cookie stays in
it alone; a new view has no cookie, so every view the Desk makes (a widget
shown again, **Try again**) starts with a handoff of its own. On
Android, NSH's `incognito` keeps nothing apart: every such view stores
into WebView's one default profile, and the handoff's cookie stays there
after the view. The Android host keeps that profile to one account at a
time. Before a signed-in engine of another account (or another instance)
starts, it deletes every cookie and all storage there (WebView's
`deleteBrowsingData`, which also takes Cache Storage and service workers;
a WebView too old for it gets the older calls, which leave those), and
starts the engine only once WebView reports none; when it cannot, the instance does
not open, and choosing it tries again. With no signed-in engine running
(at launch, and as the picker starts) it deletes them when their account
is no longer signed in there, so a sign-out leaves no cookie, offline
too. Web widgets of the instance the user switched away from lose what
they stored. The page and the view talk through DOM events of the page's
window: the view sends `hatch:widget-refresh` and `hatch:widget-units`
`{ w, h }` by injected script (the page host also sends `hatch:widget-theme`
when the user's theme changed: the page reads it again), and the page reports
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

#### Push: `hatch.host.push.get`, `push.set`, `push.openSettings`, `push.opened`

Capability `push`. Push belongs to the device: the host holds the system
permission, the push token and this device's registration with the
instance (`NotificationService.RegisterDevice`, bound to its native login
session), as the Mobile app does. An app built under its own bundle id sends
that id with the registration (`apns_topic`), since it picks the instance's
APNs key ([notifications.md](notifications.md#keys-for-other-ios-apps)). The UI
shows the switch, the system's answer and this device's name on the instance,
above everything else that decides where notifications go
(`/settings/notifications`, below); the two follow each other, as the device
is one of the destinations. Without the capability, the Notifications settings
say that push is not available in this app, or, on a computer, that its
notifications show while the app runs.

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
minutes. The user may answer later; the host then still finishes, and when
a set ends it also sends `push.changed` with the state it left, so a UI
that stopped waiting shows it. The answer is the new state, or:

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
or that the instance turned off, is said under the switch. Turning push
off drops the device, its lookup and an open rename with its draft.

When the user opens a push from the instance the host is signed in to,
the host sends the `push.opened` event with `{ notificationId: string }`.
It switches the session first (`session.changed`) when the push came from
another account it holds. The UI selects Notifications and shows that
notification's detail on top of the page the section showed, so back
returns there. The UI itself starts at the page the user opens Hatch to
(`docs/web-ui.md`, Homepage), unless the host sends a link or a push first.
A push that launched the app is sent once the UI is up:
the event waits until the UI listens, which it does as soon as it is
signed in, before the Notifications section has ever shown. A
notification deleted meanwhile shows as gone.

`hatch.host.notifications.deleted` (post, capability
`notifications.deleted`, since minor 16; the iOS host lists it). Payload
`{ notificationIds: string[] }`, at most 100 of them (the UI sends more in
several posts, and the host drops what is over): notifications the instance no
longer has, because the user deleted them here or the UI learned that somebody
else did. There is no answer. The host takes the pushes it still shows of them
off the screen, and does nothing for an id it does not know. It touches only
pushes of the engine's own instance, whatever the ids; an account that signs
out, expires or is replaced takes all of its own along, so those left are the
engine's account's, and a post of an engine that ended is refused.

The instance sends no push to say that a notification was deleted. While the
event stream was away the UI hears of no single deletion. When it starts anew
the UI reads its newest page again and posts what is missing from it; one
further back is not looked for. Its push, like that of any deletion the UI has
not heard of, stays where it is, and opening it shows the notification as gone.

The mock host (`app/dev/mock-host.tsx`) keeps push in memory: on after a
`set`, which grants the permission, and never opening settings. To play
an opened push, run `pnpm platform-ui:push-opened <notification id>`
before starting the harness (or while `nsh run` reloads it). The harness
sends `push.opened` for it if it starts within the next minute, as for a
push that launched the app. `pnpm platform-ui:push-opened --clear` forgets
it.

What a push may do on iOS. The Notification Service Extension shows only a
push that decrypts with a key this device gave one of its instances; for any
other it shows "Notification from an unverified source" and no content. It
keeps no record of the pushes it saw. One sent a second time (only Apple, or
someone who holds that exact ciphertext, could) shows that notification again
in place of the one with the same id, in the version it was sent with: nothing
new shows, the app reads the current one when it opens, and the instance
refuses an answer to a version that is no longer the latest. The extension
reads an `http://` origin in every build, for a development instance on this
device; in a Release build no such instance can have the key, as the system
refuses the app any `http://` connection.

#### Notifications on the desktop

The desktop host shows the notifications of the instance its
signed-in engine runs in the system's own, while the app runs, its window
open or closed. It asks nothing of the UI and lists no `push`: no device is
registered with the instance, so routes do not apply, and it shows what
every member's history gets. The system's settings turn it off; it asks for
the permission when the first notification arrives, and the newest 5 wait for
the user's answer. macOS asks once, and takes quitting the app before the
answer as a no.

The host follows `/api/events` over a connection of its own and connects
again when it ends, 5 seconds later and then up to a minute apart, or at once
when the network or the app comes back. About 2 seconds after a change it
reads the 20 newest notifications (`ListNotifications` by `activity`) and the
user's read position, and shows those that are:

- new since it last read them, each version of a notification once. What was
  there when the app started to follow the instance shows nothing. After a
  time without a connection, or a burst, only the newest 5 show;
- unread, on every device. This is what keeps one the user is looking at from
  showing: the Notifications section marks it read first, and only while the
  app is in use (`lifecycle()` is `active`), so what arrives behind other
  windows, or with the window closed, still shows;
- neither recalled nor answered, not the user's own, and above the lowest
  priority.

The words are a phone push's. Low priority and every edit go to the list
without a banner or a sound: the instance does not say which edits asked to
be silent. An edit takes the place of the version that shows. One that is
deleted, recalled, answered or read anywhere leaves, those of an earlier run
of the app too. What was deleted while the app was not connected it can tell
only from the 20 newest it reads as it connects again: one newer than the
oldest of those leaves, or any when the instance has fewer than 20, while an
older one stays until it is dismissed or pressed or the user's read position
passes it. A sign-out, a refused session or a removal takes away all of the
instance's before anything else.

Pressing one brings the window up and opens the notification, as a link the
user opened (`/notifications/log/<id>`), switching to its instance
without asking. With `autoOpenUrl` it opens the notification's link: a page
the UI has a screen for in the app, any other `http`, `https`, `mailto` or
`tel` address through the system. A link of another scheme opens the
notification instead, and one that names another instance asks first.

Windows asks no permission: the settings turn the app's toasts off. Its toasts
stay in the notification center after the app quit, and pressing one starts it.

#### Links: `hatch.host.link.open`

Capability `links`. The host owns the `hatch:` URL scheme and the links
the system gives it; the UI owns what a page of the instance shows. When
the user opens a link to a page of the instance the engine is signed in
to, the host sends the `link.open` event with `{ path: string }`: the
link's path on the instance, with its query and fragment
(`/agent/c1`, `/app/seed-swap#/orders/7`). Only a signed-in engine gets
it; the picker never does.

The host reads the link with `parseHatchLink` in
`packages/hatch-platform-api/deep-link.ts`, the grammar the Web and the
Mobile app share: `hatch://<path>[?instance=<origin>][#<fragment>]`, at
most 4,096 characters. The URL's host is the path's first segment
(`hatch://agent/c1` is the page `/agent/c1`, as is `hatch:///agent/c1`);
only the `instance` query parameter names an instance, and the path the
host sends is the link's without it (`hatchLinkPath`), so at most 4,091
characters (`LINK_PATH_MAX`: a link written `hatch:agent/c1` gains only the
leading `/`). It finds the
instance the link names among those it holds, by origin. A link that names none opens the one the app shows. Before it
leaves the instance it shows for another, the host asks the user, then
stops this engine and starts one signed in to that instance, which gets
the event once it listens. A link to an instance the host does not hold
is not sent: the host may offer to add it. The path the UI gets never
names an instance; one that does, or that is not a path, is dropped.

The UI shows these pages, as the app of 0.1.7 does:

| Path                                                         | Shows                                                                                                                                                                                           |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`, `/dashboard`                                            | the Desk                                                                                                                                                                                        |
| `/dashboards`                                                | the Dashboards page, over the Desk                                                                                                                                                              |
| `/dashboard/<id>`                                            | the Desk on that dashboard (the one it opens on when the instance has no such one)                                                                                                              |
| `/mobile/dashboard/<id>`                                     | the Desk on that dashboard (the phone's dashboard canvas; its other `/mobile` pages open nothing)                                                                                               |
| `/apps`, `/app`                                              | Apps                                                                                                                                                                                            |
| `/app/<slug>`, `/app/<slug>/embed`, with `#<route>`          | the App in Apps, at its route, as a pinned App opens: one that runs there is shown as it is; on a host without Apps, its page offers Open in browser; a slug the instance does not list says so |
| `/app/<slug>/manage[#<part>[/<item>]]`                       | the App's details; with `#<part>`, the page of that part over them, as `#deployments`                                                                                                           |
| `/agent`                                                     | the Agent                                                                                                                                                                                       |
| `/agent?prompt=<words>&appId=<App id>`                       | the page a new chat starts on, with that App mentioned and the words in its message, for the user to send; an App the instance does not list is left out                                        |
| `/agent/<chat id>`                                           | that chat, read on through the list until it shows, then the first page again for a chat made since; the list alone if none has it, and a chat the user picks or starts meanwhile stays         |
| `/more`, `/settings`                                         | Me (the first is the Mobile app's own page for it)                                                                                                                                              |
| `/settings/<page>`                                           | that page of the settings, over Me: the ones the UI has (`SETTINGS_PAGES` in `app/core/links.ts`)                                                                                               |
| `/notifications`                                             | Notifications                                                                                                                                                                                   |
| `/notifications/log`                                         | Notifications' delivery log                                                                                                                                                                     |
| `/notifications/log/<id>`, `/more/notification-history/<id>` | that notification's detail, as an opened push shows it                                                                                                                                          |

Any other page of the instance (the rest of the settings, an App's task
runs) opens as a
chat's link to it does: inside the app where the host shows pages
("Pages of the instance"), else with `url.open` in the browser.
Nothing opens for a reserved root (`/api`, `/cli`, `/login`, in any
letter case, as the instance routes them), an id or slug the pages do not
take, or another Mobile app page under `/more` or `/mobile`: the UI logs
it and stays where it was. A link to a section (`/`, `/apps`, `/agent`,
`/notifications`) shows that section's own page, with any page pushed in
it closed. A dashboard or an App's details opens on its section's own
page; a notification opens over the page Notifications showed, as an
opened push does, so back returns there. The
path the event carries is at most 4,091 characters (`LINK_PATH_MAX`,
above). A link the host sends before the UI
listens waits, as `push.opened` does; the UI listens as soon as it is
signed in.

The mock host (`app/dev/mock-host.tsx`) lists `links` to a signed-in
engine. To play an opened link, run
`pnpm platform-ui:link-open <path>` before starting the harness (or
while `nsh run` reloads it); the harness sends `link.open` for it if it
starts within the next minute. `pnpm platform-ui:link-open --clear`
forgets it.

#### Downloads: `url.open` with `download`

Capability `downloads`. The UI asks the host to save a file of the
instance: `url.open` with `{ url, mode: 'download' }`. The host fetches it
with the instance's session, which it holds, and saves it: on the desktop to
the user's Downloads folder, on a phone where the user picks. The UI never
sees the bytes. It takes only the instance's own files, on the instance's
origin, and refuses any other address with an error:

| Address                                       | File                                     |
| --------------------------------------------- | ---------------------------------------- |
| `/api/agent/attachments/<id>`                 | a file sent with a chat message          |
| `/api/app/<id>/download?mode=source\|repo\|…` | an App's files, its Git repository, etc. |

It answers `{ opened: true }` as the download begins, and `{ opened: false }`
when the host starts none now (on a phone, with 20 of the UI's under way or
waiting to be saved); the UI says so. The name is the one the
instance's `Content-Disposition` gives, reduced to one plain file name. The
session goes to that address only: a redirect is an answer that is no file.
The host itself says when a download fails, and why; the UI hears nothing more
of it. Signing out of the instance, or removing it, stops its downloads
without a word.

On the desktop, a file of that name stays, and the new one is numbered
(`beds (2).csv`, `beds (2).tar.gz`). The file shows in the folder only once it
is whole, already marked as one from the network. While its window is out of
view (closed, in the Dock, covered whole) the failures wait, and are told
together once it shows. Signing out also stops a file on its way to the
folder. What a native App saves (`docs/app-native-runtime.md`, "Files, links,
the clipboard and sharing") gets there the same way, but the App hears of a
failure, not the user.

On a phone, the file waits in the app's own temporary files until it is whole.
Then the system's file picker asks where it goes, and may rename it: iOS asks
once for all the files that came together, Android for one after another. It
asks only while the app is on screen; until then the file waits. Canceling the
picker discards the file, as does the app's end before the user picked. On
Android the picker may still come back with a document then, and the host says
that the file is gone. A document the user picked to write over is theirs: only
one that held nothing is deleted when the file cannot be saved.
"Downloading…" with Cancel shows for a download that takes longer than a
moment. Signing out also discards a file still waiting to be saved.

The UI offers a chat's files (a button per file on the message) and, in an
App's details, its source and its Git repository. Without the capability a
message only names its files and the details offer no download.

What a web App's page downloads (`<a download>`, or an answer that is an
attachment or that the page cannot show) is saved by the same rules. The page
may save what it made itself (`blob:`, `data:`) and the instance's files; a link to another site opens in the browser. A plain link
to the App's backend (`/api/app/…`) saves a file, says when the instance
refused it, and otherwise leaves the page as it is. Such a download goes on
after the App closes (on iOS once the backend has answered: until then it is a
load of the App's page). On Android a file the page made needs the page until
it is handed over; when the App closes first, the host says that it did not
come. An App whose page has not shown yet downloads nothing.

On a phone a page may start downloads without a tap, so they stay within
bounds. What it starts while its App is off screen runs, but shows nothing (no
picker, no progress, one failure at most) until the user sees the App again,
and goes with the App. When the user cancels a picker or "Downloading…", the
page's files that wait to be saved go too. Each page has room for 20 files
under way or waiting; the host says once that another did not start. A new
window (`target="_blank"`, `window.open`) downloads nothing: it leaves for the
browser, but for a `hatch:` link, which stays in Hatch, and for what the page
made (`blob:`, `data:`), which opens nowhere.

On a phone an answer of the backend is a file when it is an attachment, or of
any type but a page, JSON or plain text, which is what an action answers. An
Android WebView hands no answer over: the host fetches the file itself, with
the cookies of the view's session, so the backend of an `<a download>` is
asked twice. The host sends `Sec-Fetch-Site: same-origin`, without which an
App's webhook refuses a cookie, only when the WebView's own request named a
page of the instance as its `Referer`: not for a frame without an origin, for
a link with `noreferrer`, or once a redirect left the instance. The answer of
a form's POST is not saved there, and a page's own `blob:` file needs a
WebView that takes document-start scripts, as every current one does; the
page hands it over in parts, so its size is bounded by the device only. On iOS WebKit
says `same-origin` for a load but not for a download, so the view loads an
`<a download>` of the App's own page to a webhook (`/api/app/<id>/hook…`) and
saves its answer; the name is then the answer's, not the link's.

#### Folds: `hatch.host.window.changed`

Capability `window`. The host tells the UI where the display folds across
the engine's view, so a foldable's two halves each hold one column instead
of a column straddling the crease. The event's payload:

```ts
type WindowChangedEvent = {
  folds: {
    /** In the engine's view, in the points layout places views in, with
     * the margin content keeps clear of around the fold. */
    bounds: { x: number; y: number; width: number; height: number };
    /** `vertical` runs top to bottom (a left and a right part),
     * `horizontal` left to right. */
    orientation: 'vertical' | 'horizontal';
    /** `flat`: open all the way, folding there; `halfOpened`: bent. */
    state: 'flat' | 'halfOpened';
    /** Whether the fold hides what lies under it (a hinge between two
     * screens). */
    occludes: boolean;
  }[];
};
```

The host sends it once after `hello` (the UI may listen only later: NSH
keeps the event until it does), with the folds as they are then, and then on every change, with `folds:
[]` where the display does not fold: a phone, a tablet, a foldable's outer
display. A change is a change of the
payload: the host rounds bounds to the half point and sends nothing while
a region only moves within that (an animation's frames, a rounding
difference between reads). A host lists `window` to every engine, the
picker too; one that does not list it sends nothing, and the UI lays out
as on a display that does not fold. The UI takes at most `MAX_FOLDS` (8)
folds with coordinates within 100,000 points: an event with more, a
missing field, a negative size or a value that is not a number is dropped
as a whole, and the UI keeps the folds it had. A fold whose `orientation`
this version does not know is left out, and a `state` it does not know
reads as `flat`.

The UI lays out around the first `vertical` fold whose middle lies inside
the view; it ignores `horizontal` folds for now, and lays out alike for
`flat` and `halfOpened`, so the layout does not move as the hinge bends.
Over that fold:

- the sections take the whole width under the phone's tab bar: no
  sidebar across the crease;
- a section's list and its open chat or App (`ListDetailPage`) sit on
  either side of it, each at least 260 points wide, with the fold's
  bounds between them; where a side would be narrower they stack as on a
  phone;
- an App opened beside the sections ("Navigation") takes the side right
  of the fold, the sections the left, each at least 320 points wide.

`@hatch/ui` itself knows no fold: the platform UI gives each part its own
width with `PaneLayout` (`@hatch/ui/surfaces`), and an App's own layout is
unchanged.

The iOS host (`clients/ios`) reads UIKit's division reserved regions of a
view laid out as the engine's (`reservedRegions(kind: .division, options:
.includeInactive)`, iOS 27.1), active or not: `isActive` is `halfOpened`,
an inactive region `flat`, a region taller than it is wide `vertical`, and
`occludes` is always false. It reads them again after layout, after the
scene's geometry changes and on each `UIHingeInteraction` update.

Android reads the `FoldingFeature`s of Jetpack WindowManager's
`WindowLayoutInfo` for the engine's activity. They need converting, not
copying:

- `bounds` is a `Rect` in the window's pixels. Subtract the engine view's
  position in the window (`getLocationInWindow`), then divide each value
  by the display's density (`resources.displayMetrics.density`), so the
  fold is in the view's own dp, the units NSH lays out in. A seamless
  fold may have zero width; that is a fold, not a malformed one.
- `orientation`: `Orientation.VERTICAL` is `vertical`, `HORIZONTAL`
  `horizontal`.
- `state`: `State.FLAT` is `flat`, `HALF_OPENED` `halfOpened`.
- `occludes` is `occlusionType == OcclusionType.FULL` (a hinge between two
  screens). `isSeparating` does not answer it: a seamless fold that is
  half opened separates without hiding anything, so `isSeparating` stays
  out of the payload.

Like iOS, Android sends only a change of the payload it derived, not every
`WindowLayoutInfo` the tracker emits.

The mock host lists `window` and sends the fold `pnpm platform-ui:fold`
wrote: `pnpm platform-ui:fold 435` folds the harness's window top to
bottom at 435 points (`[width]`, default 20; `--state halfOpened`;
`--horizontal`), and `pnpm platform-ui:fold --clear` unfolds it. The
harness sends it each time it starts, so run it before `nsh run` (or
while it reloads).

#### The app's menu: `hatch.host.command`

Capability `commands`, for a host whose app has a menu, which on a phone is
the quick actions (iOS) or shortcuts (Android) of the application of one App's
icon. Most of the menu is
the host's: a section opens with `link.open`, signing out is the host's own.
What is about the page on screen only the UI knows, so the host sends the
`command` event with `{ command: string }`, to a signed-in engine that said
hello (`settings` to the sign-in's too):

| `command`       | The UI                                                                                                                                                                                                                     |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `back`          | does what the back button on screen does: leaves the App or the page of the instance that shows, else the pushed screen; nothing where there is none, or under a dialog                                                    |
| `openInBrowser` | opens the web's page for what shows with `url.open`, mode `browser`: the dashboard, the chat, the App, its management for its details, the notification, else the section's own page. The browser asks for its own sign-in |
| `toggleSidebar` | hides or shows the sidebar, where the look has one that hides (macOS); nothing under a dialog, or a page over the sections                                                                                                 |
| `reload`        | closes the App and opens it again, in its newest version. Only in the application of one App, whose UI knows no `back` or `toggleSidebar`                                                                                  |
| `settings`      | shows Settings over the App, which keeps running. Only in the application of one App on a phone (since minor 15)                                                                                                           |

The UI ignores a command it does not know: a later minor may add one. The
event has no answer, so the menu cannot tell whether there was a page to go
back from.

Where the user went inside a page of the instance only the host
knows: with one on screen it opens the address its view is at itself, in
place of `openInBrowser`, and the page stays open.

#### The application of one App: `hello`'s `app`

One App can run as an application of its own, on macOS
(`clients/desktop/README.md`, "The application of one App"), as an iPhone app
(`docs/standalone-ios.md`) and as an Android app
(`docs/standalone-android.md`): `hello` then carries `app`, the App it is made of. `origin` and `id` name it for good;
`slug` and `name` are those it had when the application was made. The UI
shows that App in the whole window and nothing else of the instance: no
sections, no list, no Desk.

- **Signed out** (`instances`), it shows the sign-in to `origin` in place of
  the picker. The host refuses `instances.add`, `instances.remove`,
  `instances.select` and `instances.choose`.
- **Signed in**, it opens the App by itself with `apps.open` once the
  instance lists it with a live deployment, and says so when the App is
  archived, was deleted, or the instance cannot be reached. The host refuses
  `apps.open` for any other App, and lists neither `pages` nor `widgets`.
- **Links** (`link.open`) and `apps.navigate` name only this App: the host
  hands every other address of the instance to Hatch itself, the App's own
  `/manage` and `/tasks` and the settings too, also where the App's page leads
  there. A phone without Hatch opens the browser; the macOS host says that it
  needs Hatch when it finds none. It learns the
  App's slug from `apps.open` and keeps it for the next start. A link before
  the first one has the slug kept, or the one in `app`, which another App may
  have taken since a rename: the UI opens a
  link's route only when its slug is the one the instance lists for the App,
  and the host then hands the link to Hatch. An App that runs starts again for
  a link to another page than it was opened at, as in Hatch's Apps section.
  An App asks to open another one only while the user sees it
  (`not_in_front`), also when that one is not in this application. The phone
  apps also learn the slug when they list the Apps for their widgets, and keep
  it for their next start, as a link may start them. Their own widgets and Live
  Activities (and alarms, on Android) add the App's id to their links
  (`/app/<slug>?appId=<id>#<route>`), since the system may still show one drawn
  before a rename: such a link is the App's under any slug, for the host and
  for the UI.
- **Off screen** the App keeps running: the host ends it for no background
  minutes.
- **A newer version** of the App than the one that runs is offered, not
  forced: the user reloads.
- **Settings**, on a phone, which has no menu for it: the `settings` command
  shows a page over the App with its notifications (where the host has `push`),
  what the user allowed it on this device (where the host has `consents`), the
  user's language, the App in the browser, versions, licences and signing out. Every screen that is not
  the App itself (the sign-in, a failure, archived, deleted) has a button to it,
  and once, after the App first ran, a note says where it is.
- **Notifications**, on a phone whose host has `push`, are turned on when the App runs (`push.set`),
  which the system asks the user about the first time, unless this user turned
  them off in Settings or the system does not allow them. The device gets that
  App's and no others (`docs/notifications.md`, "An iOS app made for one App").
  Pressing one shows the App: its page is in Hatch. The UI follows no list of
  notifications there, so the host lists no `notifications.deleted`.

The host always runs its built-in UI there, never the instance's package,
so no older UI meets `app`, `reload` or `settings` and none needs a gate.

#### Making one: `hatch.host.standalone.*` (capability `standalone`)

Hatch itself makes such an application, for a signed-in engine. The App's
details show it: create, open, create again, remove. A host lists
`standalone` only where it can make them (the macOS app, from a bundle with
its library and in its own place), and an application of one App never does.

```ts
// hatch.host.standalone.get, create, open and remove all take:
{
  appId: string; // The App's id, never its slug.
}
// get
{ made: boolean }
// create
{ made: true } | { error: { code: string; message: string } }
// open
{ opened: boolean }
// remove
{ signedOut: boolean } | { error: { code: string; message: string } }
```

- The App is one of the engine's own instance. The host reads its name, slug
  and icon there (`GetApp`, the icon route) and takes nothing else from the
  call. An App that would not open here is refused with the code `apps.open`
  uses (`not_found`, `not_deployed`, `unsupported_runtime`,
  `package_unavailable`).
- `running`: the application is open and did not quit within ten seconds of
  being asked. `not_writable`: the user may not write to the folder it goes
  in. `not_signed`: the system did not sign it. `failed`: anything else. The UI
  words each code itself; `message` is for logs.
- A call the instance refuses with `unauthenticated` ends no session by
  itself: the host asks `AuthService/GetStatus` first, and a session refused
  there ends as any does.
- `get`, `open` and `remove` need only the id, so the UI offers them for an
  App that is gone too, or while the instance does not answer. Show in Hatch in
  the application opens `/app/<id>/manage` for that: by the App's id, which
  `GetApp` takes as it takes a slug.
- `create` for an App that has an application puts it in the same place, with
  the App's current name and icon. Where neither changed, nothing is damaged
  and it is for this Mac's processor, the host leaves it as it is. Otherwise it first ends the
  application's session, so the user signs in to it again.
- `signedOut` is `false` when the application could not end its own session
  (it does not start, say). It is deleted all the same, and the UI says where
  that session is ended. An instance out of reach does not make it `false`:
  the token is gone from the Mac, and the instance keeps the session until it
  expires or the user ends it, as after signing out of Hatch offline.
- These calls answer after the instance did, and after an application that
  runs has quit: the UI waits two minutes for `create` and `remove`.

#### The menu bar: `hatch.host.menuBar.*` (capability `menuBar`)

On macOS Hatch draws the Apps' items in the menu bar (`docs/glance.md`, "The
macOS menu bar"), of the instance its signed-in engine runs in. The host reads
them, draws them and runs their actions itself; the UI has only the page where
the user chooses which show on this Mac (Me, "Menu bar").

```ts
// hatch.host.menuBar.get
null
// hatch.host.menuBar.set: shows or hides an App's item on this Mac.
{ appId: string; shown: boolean }
// hatch.host.menuBar.openAtLogin
{ open: boolean }
// Each answers what is true now:
{
  // Every App that is granted `menu-bar` and sent an item, those granted
  // first first. null: not read from the instance yet.
  items: {
    appId: string;
    name: string;
    shown: boolean; // The user has not hidden it here.
    fits: boolean; // false: it shows once another leaves (12 are drawn).
    elsewhere: boolean; // The App's own application runs and holds the item, shown or hidden.
  }[] | null;
  // null: this copy of the app cannot open at login, and the UI does not
  // offer it.
  openAtLogin: 'off' | 'on' | 'needsApproval' | null;
}
// openAtLogin only, when nothing was changed:
| { error: { code: 'not_offered' | 'failed'; message: string } }
```

- **Which show.** An item shows once the App is granted `menu-bar` and sent
  one, until the user hides it: here, with "Hide from Menu Bar" in its menu, or
  by dragging it out of the bar with Command held. An item the system takes out
  (macOS 26 does so to all of an app's when "Allow in Menu Bar" is turned off in
  System Settings) is not hidden: it asks to show again whenever the user goes
  to another app. The choice is kept on the Mac, per instance, account and App,
  over a sign-out; removing the instance forgets it.
- **How it follows.** Over the connection of the notifications, whether or not
  the system shows those: the host reads the list when it connects and after
  `menu-bar.updated`, `apps.updated` and `app.deployment.activated`. When the
  instance does not answer, the items stay with a "Not connected" row. They go
  at once on a sign-out, a refused session, a switch or a removal.
- **`hatch.host.menuBar.changed`** (no payload) says that `get` may answer
  something else: also when the app comes to the front and opening at login was
  changed in System Settings meanwhile.
- **An action** goes to the App's own engine when it runs, on screen or not,
  else to an engine without a window; a row with a route opens the App in the
  window. "Taps" in `docs/glance.md` has the rules. One that fails leaves a row
  that says so until the next press. An App that runs since before the grant
  refuses its actions, and the row says to close it (in its own application, to
  quit it) and open it again.
- **An application of one App** draws its App's item while it runs signed in,
  and Hatch leaves that item to it (`elsewhere`, and the UI's switch for it is
  disabled): it holds a lock in its data directory, which
  ends with the process however that ends. Its own menu has "Show in Menu Bar",
  so `hello` there lists no `menuBar` and the calls are refused.
- **`openAtLogin`** is the system's list of login items, which the user changes
  in the system's settings too. Off until the user turns it on, and only for
  Hatch itself: never for an application of one App, a copy on a read-only
  volume (a disk image), or one with another profile's data. `needsApproval`: the user has
  to allow it in the system's settings.
- **A UI older than minor 18** has no page that brings an item back, so the host
  offers it no way to hide one and sends it no `menuBar.changed`.

#### An App over the UI: `hatch.host.covered`

An App with the native capability `fullscreen` can fill the screen
(`docs/app-native-runtime.md`, "Full screen"). The host does that alone: the
UI is not asked, has no call for it, and stays laid out under the App.

```ts
// hatch.host.covered
{
  covered: boolean;
}
```

- `true` once the App lies over the UI, `false` however that ends. It needs no
  capability: a host without full screen never sends it, and until it does
  nothing covers the UI.
- While it is covered nobody sees the UI, though it is on screen and active as
  far as NSH tells it (`lifecycle()`). So the UI marks no notification and no
  Agent reply as read, and the Desk's widgets stop as they do in the
  background.
- A new engine starts uncovered. A host whose UI is replaced or stops while an
  App covers it ends full screen first.
- **A UI older than minor 20** would mark what arrives under the App as read,
  so with it the host offers Apps no full screen: `native.supports` answers
  `false`.

#### An open chat's text: the component `HatchChatText` (capability `chat.text`)

Since 1.22, and only of a browser page's host. NSH's list keeps the rows near
the screen in the page and no others, and a browser finds and selects only
what is in its page. So the UI hands the host what the whole chat says.

It is a native component (`CHAT_TEXT_COMPONENT`) and no call, so the grant
stays as it is. The UI renders it, unseen, while a chat is open, with these
props:

- `rows`: the row of the message `key` has the test id `<rows>/<key>`.
- `keys`: every message, oldest first.
- `texts`: what they say, by key, as a copy of the shown text has it. A long
  chat's come in parts, the newest messages' first; a message that changed
  says what it said before until it is read again.
- `live`: the same of messages that still change, twice a second at most.

`app/core/chat-text.ts` lists what each kind of row says. What a user is asked
for as an environment value, and that request itself, are never handed over.
The event `reveal` carries a key: the UI scrolls to that message at once. The
host forgets the text when the component goes away.

`docs/web-ui.md` says what the browser then does with it, and its limits.

#### Announcements: `hatch.host.announcements.changed`

Capability `announcements`. The central server
(`docs/central-server-protocol.md`) tells every user of the app something
very important. The host asks it, checks the answer's signature, keeps it
and decides what shows now; the UI only draws it. A host lists the
capability to **every** engine, the picker too, so an announcement shows
without a signed-in instance. A build without the server's URL, or without a
key to check its answers with, lists none and asks nobody.

The host sends the event once after `hello`, and again whenever what shows changes: an announcement came, started,
ended or was withdrawn. It is always the whole list, the `critical` ones
first and otherwise in the server's order, and an empty one clears it:

```ts
{
  announcements: {
    id: string; // 1 to 100 characters
    severity: 'important' | 'critical';
    title: Record<string, string>; // by language tag, always with `en`
    body: Record<string, string>; // Markdown
    actions: {
      label: Record<string, string>;
      url: string;
    }
    []; // at most 3
  }
  []; // at most 8
}
```

The host has checked every field (the protocol's "Answer"); the UI reads the
payload again as it reads any, leaves out an entry it cannot show and reads
an unknown `severity` as `important`.

- **What shows.** One strip above every screen, the picker's and a signed-in
  engine's alike, with the first one's title and how many more there are. It
  opens a sheet with all of them. The strip covers the window's top inset and
  its text ends before a fold.
- **Never over an App.** While an App has the whole pane there is no strip; it
  is back on leaving the App. Where the App has a pane of its own (beside its
  list, "Open beside", the far side of a fold), the strip is above the UI's
  part only and the App's view neither moves nor shrinks.
- **No dismissal.** Neither the strip nor the sheet offers it: the user
  closes the sheet, and the strip stays until the host leaves the
  announcement out.
- **The whole text.** The sheet scrolls. A body has only the protocol's
  limit, none of a notification card's; one that cannot be drawn (nested past
  a phone's width, or without any words to draw) shows as its source, never
  as nothing. An action's label takes as many lines as it needs.
- **Language.** The host sends every language. The UI takes the first of the
  user's that a text has: the one the signed-in user picked, then the
  device's in their order. A language matches by the exact tag, else the same
  region, else without one (`pt` for `pt-AO`), else by another region of it;
  the Chinese scripts count as different languages (`zh-Hant-HK` is `zh-TW`
  before `zh-CN`). Without any it is another script of one of them, else
  `en`. It follows a change of the language at once.
- **Links.** An action, and a link in a body, opens as any link of the UI
  does (`url.open` in the browser, or NSH's `openURL` without that
  capability), and only an `http://` or `https://` one in printable ASCII
  without a user name in front of its host. An action does nothing else.
- **Not the instance's.** What the central server announces is about the
  app. Its record is the app's: signing out, switching or removing an
  instance keeps it. The instance learns nothing of it from the host, but an
  instance's own package draws the strip, as it draws everything else.

The iOS, Android and desktop hosts have a URL, a list of keys and a release
channel as build settings (their READMEs), all empty but the channel. The mock host
lists the capability and sends what `pnpm platform-ui:announcements` wrote:
an example, or a JSON file's payload (`<file>`, `-` for standard input);
`--clear` sends an empty list. Run it before `nsh run` (or while it reloads).

#### Signing out, the theme, the language and licenses

These serve the Me section (see "Navigation"). Each has a capability of
its own; without it the UI makes no such call.

`hatch.host.session.signOut` (capability `session.signOut`). Request
`null`. Answer `{ signedOut: boolean }`, or
`{ error: { code: string; message?: string } }` when it could not sign
out; a host may answer `null` or `{}`, read as signed out. An `error` that
is not `null` wins over `signedOut`. The host owns the session, so the UI
never calls the instance's sign-out itself. Me offers Sign out with this
capability, once the user confirms. A host that signs out:

1. blocks at once: from here until the token is forgotten it gives no
   engine the session, and no sign-in to the instance or App open
   begins (a screen rebuilt meanwhile starts the picker);
2. ends every App and widget session it runs for this engine, sending
   `apps.closed` with `signed_out` for each;
3. moves what Apps saved on this device for the instance (every
   account's) aside in one rename, into `accounts-forgotten-*`, without
   deleting it: the UI waits only 30 seconds;
4. drops this device's push registration (`UnregisterDevice`), as the
   Mobile app does, revokes the session on the instance
   (`POST /api/auth/sign-out` with the token), forgets the token and
   sends `session.changed` with `null`;

then answers, and (5) deletes what it moved aside in the background; each
launch deletes any `accounts-forgotten-*` left. An app that stops at any
step comes back either signed in with what its Apps saved intact, or
signed out with leftovers that launch deletes: never signed in with them
moved aside. The iOS and Android hosts save that a sign-out began before
step 3, and their launch ends that sign-out; when they cannot save that,
they move nothing aside. The desktop host's instance list says signed out
before step 3 and names the token still to revoke; its launch moves aside and
deletes what Apps saved for every instance signed out, and revokes that token.
What step 3 did not move (its rename failed, or the host could not save the
sign-out's start) stays under that account, where only its next sign-in opens
it, until a later sign-out moves it. The desktop's Apps start with new storage
instead, and the next launch deletes the old one. A failure in the App
clean-up never skips the revoke or the forget. The UI shows
the signed-out screen on `session.changed`, not on the answer. A step the
instance cannot take (offline) does not stop the host: it still forgets the
token. `{ signedOut: false }` means the host did not sign out (the user
cancelled a prompt of its own, say); the UI says it could not sign out and
stays as it was, as it does when the call fails. An `error` is shown the same
way, with its `message` (in the user's language, as the host words it) under
the failure. The UI waits up to 30 seconds for the answer, and after a
`signedOut` answer up to 30 seconds more for `session.changed`; past either it
says it could not sign out and offers Sign out again. An open or a Show again
still in flight when its App ends with `signed_out` reports no failure: a late
session in its answer is closed, not kept.

The host then stops the engine and starts the picker once
it answered; the instance stays saved, signed out.

`hatch.host.theme.changed` (post, capability `theme`). Payload `null`. The
user picked another theme or accent on the appearance page
(`ThemeService.SetTheme`), or for one
App on its page (`SetAppTheme`, `ResetAppTheme`). The host
reads `/api/theme/native` again with the token, and that of every App it runs
(`docs/app-native-runtime.md`, "Themes in the native hosts"). It sends
`hatch.theme` to this engine, and to each App session whose theme is another
one, as when a theme changes elsewhere
(the desktop host reads it again when the instance's platform events say so,
`theme.updated` for this user or `themes.updated`, and each time the app comes
back to the foreground, and sends one that changed). The phone hosts and the
page host follow no events of their own, so there the UI also posts it when the
events it follows (`/api/events`) say so, and each time it connects to them: a theme picked on
another device, or on a page over the sections, reaches the status bar and the
Apps while they are on screen. The UI of one App (`hello`'s `app`) follows them
there for this alone. The answer's `appearance` (`light` or
`dark`) says how the system draws over the UI: iOS and Android give the status
bar (Android the navigation bar too) light text on a dark theme, on every
screen, an App's and a page's too, whatever the device's own appearance.
Without the capability the page
works and saves all the same; the host is not told, and applies the theme when
it next reads it.

`hatch.host.theme.shown` (post, capability `appThemes`, since 1.25). Payload
`{ appId: string | null }`: an App with a theme of its own has the top of the
surface and both its sides, its title bar included, whether it runs, opens or
could not open. The host draws what lies on it in that App's theme until the
next post: the status bar, a desktop window's title bar and ground. `null`: in
the user's again. The UI posts `null` too while something of its own is beside
the App (its sidebar, its list, another App) or above it (its row of tabs, an
announcement). What it may still have is its bottom bar, on Android under the
system's navigation bar, which therefore stays in the user's theme. Without the capability every App is drawn in the
user's theme, so the UI draws the title bar, the messages and the widget cards
of every App in it too. The application of one App has no such capability: its
host draws all of it in that App's theme.

`hatch.host.language.changed` (post, capability `language`). Payload
`{ language: string | null }`: the user's language as the instance stores
it (`en`, `zh-CN`), or `null` while they picked none, when each client
follows its device. The UI posts it once it reads the language after
signing in, and each time the user picks another in Me. The UI has shown
itself in that language already (`showLanguage`); the host may show its own
screens (menus, sign-in) in it. The iOS and Android hosts show their dialogs
and the title of the notices in it (Android also what it words itself on
widgets and notifications). Every host keeps it on the device and gives it to
the next engine in `hello`. The system's own prompts (iOS's reason for the
camera) go by the device always. Signing out returns the UI to the
device's language. It then posts `null` to a host that gives no `language` in
`hello`, so that host's screens follow the device again; one that gives it
forgets it itself (above). When the language of a
user who just signed in cannot be read, the UI shows a retry in Me and goes on
in the language of `hello`; on a host that gives none it posts `null`. A user
who picked a language can go back to none in Me (`clear_language` of
`UpdateInterfacePreferences`), which posts `null` too. While one user is signed in, the UI does not post the same
value twice in a row. It starts from
`hello`'s value when a user signs in; on a host that gives none it forgets
what it posted, so a sign-out's `null` may be followed by another `null` when
the next user's first read fails.

`hatch.host.licenses.show` (capability `licenses`). Request `null`.
Answer `{ opened: boolean }`; `false`, or a failed call, shows that the
notices could not open. The host shows the open source notices of
what it bundles: the engine, the platform UI and their dependencies. Me
offers the row only with the capability.

`hatch.host.clipboard.write` (capability `clipboard.write`, since minor 29).
Request `{ text: string }`, at most 262,144 bytes of UTF-8. Answer
`{ copied: boolean }`: whether the text is on the clipboard now, in place of
what was there. A host refuses a longer text, and any call of the picker. The UI
asks only when the user presses a copy button (a new API key, the commit in
About); without the capability it shows no such button, and the text can be
selected. Nothing gives the UI what is on the clipboard: NSH's own `clipboard`
grant is for reading and writing at once, so the UI does not have it. In a
browser the page's own clipboard is used, and the host lists no capability.

The mock host (`app/dev/mock-host.tsx`) plays all of them. Its sign-out
follows the order above: it ends its App and widget sessions with
`signed_out`, turns push off (it has no device registration of its own),
revokes the dev token on the instance, sends `session.changed` with `null`
and then starts the picker. It draws the user's
theme from `/api/theme/native` at start and after `theme.changed`, and
logs the App whose theme it would draw around the UI, the language and the
licenses it would show. It copies with the browser's clipboard.

#### What Apps may use on this device: `hatch.host.consents.list`, `consents.withdraw`

Capability `consents`, since 1.17; a signed-in engine's only. An App's
sensitive native capability needs the consent of the device's user, which
the host asks for and keeps on the device
([app-native-runtime.md](app-native-runtime.md), "Device consent"). Me then
has "App permissions", the list where the user takes one back; without the
capability it has no such row. A host lists it once it offers Apps a
sensitive capability: the Android host and the iOS host do, and the desktop
host on macOS, to a UI of minor 23 or later and not in the application of one
App.

`consents.list` (request `null`) answers what the signed-in user of this
engine's instance allowed on this device, and nothing of another account or
instance:

```ts
{
  consents: Array<{
    appId: string;
    capability: string; // `alarm`, `health`, `device-http`
    params?: Record<string, string[]>; // what of it, since minor 26
    at: string | null; // when last allowed, ISO 8601
  }>;
}
```

`params` are those the consent covers, such as `read` and `write` of `health`
with their types. A value the UI does not know shows by its id, and a param it
has no words for by its name and values. Without `params` the UI names the
capability alone.

The instance names the Apps (`ListApps`): one it does not list shows as
"Unknown App", and a capability the UI does not know by its id. Both can be
withdrawn.

`consents.withdraw` takes `{ appId, capability }` and answers
`{ withdrawn: boolean }`. The account is always the engine's own, never one
the request names. The host forgets the consent, then clears what the App
kept on the device by it (its alarms, also one that rings now; its server and
the key to it), and answers.
Withdrawing one that is gone answers `true`. `false`: the host could not write
it, so the App may still use the capability, though what it kept is cleared;
the UI says it failed and shows the list again. On a Mac the App may not use it
again until Hatch restarts, unless the user allows it anew. For a server whose
key could not be deleted a new yes does not count either, until the key is gone
or Hatch restarts ([device-http.md](device-http.md)). The App may ask again the
next time it needs it, also in the run that is open.

There is no event: the UI reads the list each time its page comes on screen.

The mock host keeps one consent, of an App the instance does not have.

#### Apps' actions on the home screen: `hatch.host.actions.list`, `actions.pin`

Capability `actions`, since 1.27; a signed-in engine's only. A launcher that
takes shortcuts from an app can hold what an App offers outside its window
([app-actions.md](app-actions.md#the-android-client)). The App's page then
lists its actions, each to add to the home screen; without the capability, or
where the App offers none, it has no such section. Where they cannot be read,
the section says so, with a button to try again. Only the Android host lists
it, and only where the launcher takes them. Elsewhere actions are in the
system's own places (Shortcuts).

`actions.list` takes `{ appId }` and answers what the App offers the signed-in
user now, in its own order: `{ actions: Array<{ name, title }> }`. The host
asks the instance, and its shortcuts follow the answer.

`actions.pin` takes `{ appId, name }` and answers `{ asked: boolean }`. `true`:
the launcher asks the user, and what they say to it the host does not learn.
`false`: it did not take it, or the App does not offer the action any more; the
UI reads the list again to say which. The UI names an action and nothing else;
the host makes the shortcut from its own list.

#### The Apps' servers: `hatch.host.servers.*` (capability `servers`)

Since 1.23; a signed-in engine's only. An App with the native capability
`device-http` can answer other devices on the network, also while it is off
screen ([device-http.md](device-http.md)). The user has to see which Apps do,
and be able to end it, so the UI marks them in the list of Apps and offers
"Stop server" in their menu.

```ts
// hatch.host.servers.changed
{
  servers: Array<{
    sessionId: string;
    appId: string; // since 1.24
    reachable: boolean;
    reason: string | null; // why not, as in device-http.md
  }>;
}
// hatch.host.servers.stop
{
  sessionId: string;
}
```

- The event has every session of this engine that others can reach now
  (`reachable`), and those with a server that goes on off screen but waits.
  `reason` says for what: `no-network`; `network-changed` or `no-port`, where
  the UI asks the user to open the App; `unconfirmed`, or a later one, for
  which it only says that the server is paused. One that only pauses while its App is off screen is not in it. The
  host sends it on every change; a new engine starts with none.
- Since 1.24 an App may be in it that the UI did not open: the host started it
  again with itself, for the server that was on
  ([device-http.md](device-http.md#starting-again-with-hatch)). The UI takes
  the session as the App's own, with `presentation` `embedded`: it shows it,
  closes it (`apps.close`) and hears `apps.closed` as of any other. `apps.open`
  of that App answers the same session. The host starts none for a UI older
  than minor 24.
- `servers.stop` answers `null`, also when that session has no server any more.
  The App hears that its server ended, and may start it again only while it is
  on screen. The consent stays: that is taken back in "App permissions".
- **A UI older than minor 23** shows neither, so with it the host offers Apps
  no server and does not list `servers`. The desktop host does not list
  `consents` either; the iOS host does, also before iOS 26, where there is
  nothing to allow then.
- The application of one App has no list of Apps, so its host does not list
  `servers` and refuses the call. On a Mac, where it has no way to "App
  permissions" yet, it offers the App no server either; on iOS and Android it does.
- The iOS host has no server that goes on off screen, so its event only ever
  lists the App on screen. The Android host has, and starts none again.

#### The instance picker

A host keeps the instances the user signs in to and a session for each,
where it keeps secrets (the Keychain, Android's Keystore, the system's
credential store). Signed out, or when the user asks to switch, it starts
an engine of its own for the **picker**: the built-in copy, with no
session. That engine, and only that one, lists the capability `instances`
in its `hello` answer and gets the calls below. The picker never sees a
token: the host runs the sign-in and keeps what it gets.

Which engines get the picker's calls is the host's to enforce, by how it
started each engine, never by what the engine asks or which package it
runs:

- The host starts the picker from its built-in copy, at launch when no
  saved instance has a session, after a sign-out, a refused session or a
  removal of the instance it ran, and on `instances.choose`. It answers
  `session.get` with `null` there and sends that engine no
  `session.changed` with a session.
- It answers `instances.*` and `signIn.*` only from that engine. From any
  other engine (a signed-in one, whichever copy it runs, the instance's
  package included, and every App engine) it refuses them as calls it does
  not handle, and it leaves `instances` out of their `hello`. Both copies
  share one grant, so the grant does not tell them apart: the host's own
  record of what it started does. An instance's code therefore never
  learns which other instances the user has, or reaches their sessions.
- A signed-in engine may only ask to leave for the picker
  (`instances.choose`): no origin, no list, no answer but whether the
  picker shows.
- A host should also narrow `capabilities.host` in the grant of every
  engine but the picker to leave the picker's calls out
  (`instances.list`, `instances.add`, `instances.remove`,
  `instances.select`, `signIn.begin`, `signIn.cancel`), so that NSH
  refuses them before they reach the host ("The grant it runs under"
  allows narrowing). The host's own refusal stays the rule; this is a
  second wall.

The picker's calls, each answered within 30 seconds (the UI's limit).
Every request the host makes to an instance for them (the probe, the
device login, the checks after it, the sign-out) follows no redirect: a
3xx is an answer it cannot use.

`hatch.host.instances.list` (capability `instances`). Request `null`.
Answer:

```ts
{
  // Most recently used first; one entry per origin.
  instances: {
    origin: string; // as `instanceOrigin` writes it
    user: { id: string; name: string; email: string | null } | null; // signed in there
    expired: boolean; // the instance refused its last session
  }[];
  current: string | null; // the instance the host ran last
}
```

The UI leaves out an entry it cannot read (and logs it), so one bad entry
does not hide the others.

`hatch.host.instances.add` (capability `instances`). Request
`{ origin: string }`: what the user typed, as the UI wrote it with
`instanceOrigin` (an address without a scheme is `https://`). The UI
itself refuses `http://` on another device and says that plain HTTP works
only on this one, and only in some apps; for a loopback address typed
without a scheme that the host cannot reach or check, it suggests trying
`http://`. A host that takes plain HTTP on no address (the Mobile app
outside development builds) answers `invalid_origin`, and the UI asks for
the `https://` address again. The host
writes it the same way again (WHATWG URL rules: `https://host[:port]`,
`http://` only on loopback, nothing after the authority) and refuses
anything else with `invalid_origin`. It then checks that the address is a
Hatch instance before it saves it: an anonymous
`POST /api/rpc/hatch.platform.v1.AuthService/GetStatus` with `{}` must be
refused with HTTP 401 and Connect's `unauthenticated` (`not_hatch`
otherwise; no answer, a timeout of about 15 seconds or a certificate the
system refuses is `unreachable`). An instance already saved is answered
as it is, unchecked. Answer
`{ instance: <entry as in list> }` or
`{ error: { code: 'invalid_origin' | 'unreachable' | 'not_hatch' | string; message: string } }`.

`hatch.host.instances.remove` (capability `instances`). Request
`{ origin: string }`. With a session there, the host first signs out as
`session.signOut` does (step 4: the push registration, then the session
on the instance; offline, it forgets the session anyway). It
cancels a sign-in under way to that instance, forgets the instance with
its session, its cached platform UI package and the platform UI's storage
for that origin, and answers `{ removed: boolean }` (`false`: it was not
saved). A host that cannot forget it (its list cannot be written) refuses
the call and keeps the instance saved, session and all; the UI says the
removal failed and lists the instances again.

`hatch.host.instances.select` (capability `instances`). Request
`{ origin: string }`. With a session saved for it, the host makes it the
current instance, stops the picker and starts the platform UI for it
("Starting it" below). It may answer `{ selected: true }` first or stop
the engine without answering. Otherwise it answers
`{ error: { code: 'not_found' | 'signed_out' | string; message: string } }`;
on `signed_out` the UI shows the sign-in.

`hatch.host.signIn.begin` (capability `instances`). Request
`{ origin: string }`, a saved instance (`not_found` otherwise). The host
starts Better Auth's device login (RFC 8628) under its own device client:
`POST /api/auth/device/code` with `{ client_id }`, where the client is
`hatch-mobile` on iOS and Android and `hatch-desktop` on the desktops
(`src/auth/device-clients.ts`: the approval page names it, and
`hatch-desktop`'s brings the app back to the front afterwards). No answer
is `unreachable`; a 5xx or a 429 is `unavailable`, which says nothing
about the app, so the UI shows its generic failure; any other refusal, or
an answer it cannot use, is `refused` (an
instance that does not know the client is too old for the app), except a
sign-in page on another origin, which is `other_origin`: the instance
goes by another address than the one saved (`localhost` for
`127.0.0.1`), and the UI asks to add it by its own. It answers:

```ts
{
  attemptId: string; // names this sign-in in cancel and ended
  userCode: string; // [A-Za-z0-9-]{1,64}
  verificationUrl: string; // exactly <origin>/cli/authorize?user_code=<userCode>
  expiresAt: number; // ms since the epoch; at most 30 minutes ahead
}
```

`verificationUrl` is the instance's own `verification_uri_complete`,
passed through once the host checked it as the UI does (`signInPage` in
`app/host/contract.ts`: this origin, path `/cli/authorize`, only
`user_code`, the same code); an instance that names another page is
`refused` (`other_origin` for its sign-in page on another origin), never
rewritten to the saved origin, as in the Mobile and desktop apps. The UI refuses an answer it cannot use (another page, an
`expiresAt` in seconds) and cancels it with `signIn.cancel`, so the host
stops polling; it waits at most 30 minutes whatever `expiresAt` says.

The host polls `POST /api/auth/device/token` at the grant's interval (5
seconds when it names none, 5 more after each `slow_down` or HTTP 429).
Only the grant's own answers end the sign-in: no answer, a 5xx, HTTP 407,
408 or 425, or a body it cannot read is asked again at the next interval,
except that the desktop host ends it as `failed` on any other 4xx (a
missing endpoint's 404 page will not change). One sign-in runs at a time:
`signIn.begin` cancels the one before.

The UI checks `verificationUrl` itself and opens only that page, in the
browser (`url.open` with `browser`), at once and again on request, and
shows `userCode` for the user to compare. The browser is where passkeys,
password managers and an existing session work; the instance's approval
page names the app and refuses any other client.

On approval the host checks the token it got (printable ASCII, at most 8
KiB), asks `AuthService.GetStatus` with it, which must name a sign-in
session and its user, and describes the instance's platform UI package
(`GetPlatformUiPackage` with `description_only`). If the package is built
for a host contract major the host does not serve, the host revokes the
new session and the sign-in ends `too_new` (above its range) or `too_old`
(below it). An instance that serves no package, or does not answer the
description, passes: the host runs its built-in copy there, as for any
start. Otherwise it saves the session (revoking the one it held for that
instance before, if any), makes the instance current, sends
`signIn.ended` with `signed_in`, stops the picker and starts the platform
UI for the instance.

A sign-in to a too-new instance is refused, while an instance saved before
it became too new runs the built-in copy (the fallback in "Starting it"):
at sign-in the user has nothing there yet in this app and can update it
first, so the host says why and keeps nothing; an instance the user
already works with stays usable rather than locked out after the instance
was upgraded.

`hatch.host.signIn.cancel` (post, capability `instances`). Payload
`{ attemptId: string }`. The host stops polling and sends nothing more for
that attempt; a token that still arrives is revoked, never saved. The UI
cancels when the user does and when they leave the page.

`hatch.host.signIn.ended` (event). Payload
`{ attemptId: string; outcome: 'signed_in' | 'denied' | 'expired' | 'too_new' | 'too_old' | 'failed' | string }`:
`denied` when the user declined on the instance, `expired` at
`expiresAt` or the grant's `expired_token`, `failed` for anything else.
The UI reads an outcome it does not know as `failed`, and an event for an
attempt it no longer waits for changes nothing. Should the host never send
one, the UI stops waiting 15 seconds after `expiresAt` and cancels.

`hatch.host.instances.choose` (capability `instances.choose`, any
signed-in engine). Request `null`. Answer `{ opened: boolean }`. The host
shows the picker: it ends the engine's App sessions with `apps.closed`
(`signed_out`), stops it and starts the picker, where the current
instance shows as current; selecting it again starts it again. A host may
instead keep the signed-in engine running beneath a picker it shows over
it, and end it only once the user switches to another instance; selecting
the current one then returns to it (`{ selected: true }`; a picker that
stays shown works again). In that variant `signIn.ended` goes only to the
picker engine, never to the kept one, and removing the kept engine's
instance first ends that engine and its App sessions (`apps.closed`,
`signed_out`). Me offers Switch instance with this
capability; a signed-out engine that is not the picker offers the way to
it.

**Switching.** Whatever starts another instance's engine (`select`, a
sign-in, a removal or sign-out followed by another choice), the host first
ends every App and widget session of the engine it stops with
`apps.closed`, reason `signed_out` (the reason that already covers a
switch of instance), as in "One instance per engine".

The mock host plays the picker against real instances: it checks
addresses, signs in with `hatch-mobile`, checks the approval page as a
host must, checks the session and the package's host contract, revokes a
token approved after a cancel, and keeps what it saved across runs. It
runs the source in one engine, so it has no cached package and no
per-instance storage to clear on a removal.

### Events

| Event                              | Payload                                                                                                                                                                                                        |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hatch.host.session.changed`       | The `session.get` answer: a new token for the same user keeps the screens; another user of the same instance rebuilds them; `null` signs out. Never another instance (see "One instance per engine").          |
| `hatch.host.apps.closed`           | `{ sessionId: string; reason: string }`: a session ended. `reason` is `closed`, `crashed`, `evicted` (the host stopped it to run another) or `signed_out`; the UI reads a reason it does not know as `closed`. |
| `hatch.host.apps.navigate`         | `{ sessionId: string; slug: string; route: string }`: an App session asked to open the App `slug` at `route` (`hatch.nav.open`).                                                                               |
| `hatch.host.apps.route`            | `{ sessionId: string; route: string }`: the session's App is at another route of its own (capability `apps.route`).                                                                                            |
| `hatch.host.widgets.started`       | `{ sessionId: string }`: the widget's entry module ran.                                                                                                                                                        |
| `hatch.host.widgets.refreshable`   | `{ sessionId: string; supported: boolean }`: the widget said whether it refreshes.                                                                                                                             |
| `hatch.host.widgets.refreshed`     | `{ sessionId: string; requestId: string; ok: boolean }`: the widget finished the refresh `requestId`.                                                                                                          |
| `hatch.host.push.changed`          | The `push.get` answer: push turned on or off (also when a `push.set` ends), or the system's permission changed outside the UI.                                                                                 |
| `hatch.host.push.opened`           | `{ notificationId: string }`: the user opened this notification's push; the UI shows its detail.                                                                                                               |
| `hatch.host.link.open`             | `{ path: string }`: the user opened a `hatch:` link to this page of the instance (see "Links").                                                                                                                |
| `hatch.host.window.changed`        | `{ folds: HostFold[] }`: where the display folds across the engine, sent after `hello` and on every change (see "Folds").                                                                                      |
| `hatch.host.announcements.changed` | `{ announcements: HostAnnouncement[] }`: every announcement to show now, sent after `hello` and on every change (see "Announcements").                                                                         |
| `hatch.host.command`               | `{ command: string }`: the user chose this in the app's menu, about the page on screen (see "The app's menu").                                                                                                 |
| `hatch.host.menuBar.changed`       | None: what `menuBar.get` answers may have changed (see "The menu bar").                                                                                                                                        |
| `hatch.host.covered`               | `{ covered: boolean }`: an App fills the screen over the UI, or no longer does (see "An App over the UI").                                                                                                     |
| `hatch.host.servers.changed`       | `{ servers: { sessionId: string; appId: string; reachable: boolean }[] }`: the Apps that have a server on this device (see "The Apps' servers").                                                               |
| `hatch.host.signIn.ended`          | `{ attemptId: string; outcome: string }`: a sign-in the picker started ended (see "The instance picker").                                                                                                      |

### Library calls

`@hatch/ui` makes some host calls of its own (`docs/app-native-runtime.md`).
The grant includes them, and a host may refuse them: the library then keeps
its own theme, title and route.

- `hatch.theme.get`
- `hatch.nav.setTitle`
- `hatch.nav.setRoute`
- `hatch.nav.open`

In an App it also asks `hatch.native.supports` and opens links outside the App
with `hatch.links.open`. The platform UI is granted neither.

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
  widgets and their layout at each breakpoint), `CreateDashboard`,
  `UpdateDashboard`, `DeleteDashboard`, `ListAvailableWidgets` (what the Apps
  offer to add) and `SaveDashboardLayout` (the widgets and all three layouts
  as one change), `PinService.ListPins`, `PinApp` (with `ifAbsent`),
  `UnpinApp`, `SetDashboardPinned` and `ReorderDashboards`, and `AuthService.CreateHandoff` for each web widget's
  view. These are the RPCs `hatch dashboard` and `hatch pin` use.
- App icons from the authenticated icon route `ListApps` names
  (`/api/app/<id>/icon?v=<key>&size=64`), shown as `data:` URLs because an
  image URL cannot carry the token.
- For the Me section: `AuthService.GetStatus` (the user's name and email
  as the instance has them now), `ServerService.GetServerInfo` (the commit
  the instance runs; it has no version number), `PreferenceService.
  GetAgentPreferences` and `UpdateAgentPreferences` (`messageMode`),
  `GetInterfacePreferences` (read once signed in, and applied to the
  whole UI) and `UpdateInterfacePreferences` (`language`),
  `ThemeService.GetTheme`, `ListThemes` and `SetTheme` (`theme`, `accent`
  or `clearAccent`), `ValidateTheme`, `CreateTheme`, `UpdateTheme` and
  `DeleteTheme` for the library of themes, and the user's picture from
  `/api/users/<id>/avatar?size=128` (404 while there is none). These are
  the RPCs `hatch preferences` and `hatch theme` use.
- For an App's details: `AppService.GetApp`, `PinService.ListPins` (to
  mark it pinned) and its icon at 128 pixels; for a native App's theme
  `ThemeService.GetAppTheme`, `SetAppTheme` and `ResetAppTheme`.
- For what is around Apps with a theme of their own: `ThemeService.
  ListAppThemes`, and `/api/theme/native?app=<id>` for each.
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
  UI connects again after a failure, waiting longer each time. On
  `apps.updated` (an App was archived, restored, deleted or renamed, or a
  native capability granted or revoked) and `app.deployment.activated` it
  reads the App list again.
- The run routes under `/api/agent/*`, which the Web and Mobile apps also
  use: start a run, cancel it, answer a question, upload attachments, and
  follow the event stream (`GET /api/agent/runs/:id/events?after=<seq>`),
  which resumes after the last sequence number when the connection breaks.
  The chat says it reconnects until the stream is open again, or, when it
  replays the run from its start, until the replay is back where it was.
  A message sent while a run works, or while a retry starts one, goes to
  the chat's tray (`POST /api/agent/sessions/:id/pending`), which
  `GetSession` returns; the tray's messages are edited (their text, which
  keeps the mentions the edit leaves whole; a message of files only edited
  down to no text sends no text part, as a new one does) or switched
  between queue and steer with `PATCH`, cancelled with `DELETE`, sent now
  with `POST .../pending/:messageId/send-now`, and a paused tray goes on
  with `POST .../pending/resume`. Retrying a failed turn is
  `POST /api/agent/runs` with `retry: true`, and stopping the automatic
  retry `GetSession` reports is `DELETE /api/agent/sessions/:id/auto-retry`.
  Once that retry is due the chat is read to follow the run it starts,
  less often while the instance has not started it (after 1.5 s, then up
  to every 10 s, as for a waiting tray).
- Environment values a run asks for go only to
  `POST /api/agent/runs/:id/env`, each with the Agent's or the user's
  `secret` choice. They are typed into secure fields, held in memory only
  while the request waits (until the run takes them, from here or another
  device, ends, or can no longer be followed; a stream that replays the
  run from its start keeps them), and never written to NSH storage or logged. A private
  value stays out of the model and the transcript; one the user chose to
  share goes to the AI and stays in the chat's history, as the card says.
  The instance has no route to decline a request: declining stops the run
  that asked, after a confirmation that says so, and only while this
  screen still shows the request. The cancel names no request, so when
  another device answers it a moment before this one hears so, the run is
  stopped all the same.
- The model of a new chat is the one last picked on this device (NSH
  storage, keyed by origin and user, as the Web keeps it per browser) when
  the catalog still offers it, else the instance's default. A reply uses
  the chat's own model unless the user picks another for it.
- The thinking level goes with the model, as on the Web: another model
  starts at its own default level, the model in use keeps its level, and
  the menu's "Thinking" entry chooses among the levels the catalog gives
  the model (none for one that does not reason). A message names a level
  (`thinkingLevel`) only when the user picked one here, so an instance from
  before levels, whose catalog has none, never sees the field; otherwise
  the instance keeps the chat's own (`GetSession`'s `thinking_level`, which
  the picker shows). A level the instance refuses
  (`agent.thinkingLevelUnsupported`) is dropped, and the draft stays.
- `@` in the composer mentions an App: the list is `ListApps`, read again
  each time it opens. The message carries the App as a part of its own
  between the text (`{type: 'app', id, name, slug}`, at most 32), as the
  Web's composer writes it, and a sent message marks it. The instance
  refuses a message of mentions alone, so Send, and Save for a waiting
  message, stay off until there is another word or a file.
- A step of a reply (a tool call, or thinking) is a line that opens in
  place to the call's inputs, its output or, for an edited file, the lines
  that changed, and its whole request. `app/core/steps.ts` reads them from
  the stored messages or the event stream by the Web's rules, and hides
  what the Web hides (the value `query_app_kv` sets, unless the call says it
  is no secret); `test/steps.test.ts` keeps the two equal. An open step
  lays out at most 16,000 characters of a text, its start and its end with
  a line that counts the rest, in a box that scrolls. Which steps are open
  is kept with the chat, by the call's id, so a call opened while it runs
  stays open in the saved reply. Thinking has no id that the stream and the
  saved reply share, so an open thinking step closes when that arrives.

Unread state is per device. The UI stores in NSH storage when each chat
was last opened on this device, keyed by origin and user. A chat is unread
when it changed after that time and is not open. The first run stores a
baseline, so a fresh install shows nothing as unread.

## Navigation

The sections, Desk (the first, shown at start), Agent, Apps,
Notifications and Me, are an `AppShell`: a sidebar on wide panes,
iOS's floating tab bar and Android's navigation bar on phones, tabs at the
top in a narrow desktop window. Each section is one `ListDetailPage`: the
list and the open chat or App side by side on wide windows, and a pushed
page on narrow ones. Back from an App opened from another section (by a
pin, the search, a link, a notification, a chat) leads to that section, at the
page it was left at; the App has the button beside the list too. From an App
opened over another it leads to where the first was opened. Once the user
picks an App in the list or changes the section, Back leads to the list. In a
browser the history does this (`docs/web-ui.md`). Each platform's look comes
from `@hatch/ui`. Row
actions are a context menu on desktop and web, and swipe actions on iOS
and Android. The Apps list follows the Mobile app's: archived Apps left
out, by name, searchable, an App without a live deployment marked
(building, deploy failed, not deployed) and opening to say so; a running
App's row shows a status dot and can be closed. An App still opening can
be given up (Cancel on its page and in its row's menu): the host may take
up to two minutes to open one, and an open waits for the App's earlier
requests. An App that answers after that is closed.

Where the window holds two columns of at least 320 points (an iPad, a
desktop window, a foldable open flat, and also a large phone held
sideways, whose two columns are each wider than a small phone held
upright), a running App's row menu offers Open beside, as the Web Desk and
the Mobile app do: the App opens in a column of its own beside the
sections, at the fold where the display folds ("Folds") and in two equal
parts elsewhere, and stays there while the user moves between sections or
opens another App in Apps, so two Apps run and show at once. One App is
beside at a time, and an App shows in one place: opening the one beside in
Apps takes it from beside, and putting the App Apps shows beside closes it
there. Hide takes it from beside and keeps it running (it counts as in the
background, so the host's background limit applies); Close, there or in
its row's menu, ends it. When the window narrows past two columns (a
foldable closed, a smaller iPad window), the App keeps running out of
sight and shows beside again once there is room. An App the host ended
stays beside, saying why, with Open to start it again; one that also left
the list leaves beside. A Close the host could not do leaves the App
running beside, unless another App went there meanwhile. An App the host
shows outside the UI (`presentation: 'external'`) is not offered beside,
and one that opens that way leaves it.

With an App beside, the sections lay out in their own column, as on a
narrower window: below 720 points they take the tab bar rather than the
sidebar, and below 960 a section shows its list or its open item, not
both, as iPadOS does when a split view narrows to a compact width. The
App beside is what the user chose to see at the side; the sections give
it the room.

The screens keep clear of the window's left and right safe area (a
phone's camera held sideways, the Duo's status bar along one side of its
open display): the UI lays its panes out between them, from `safeArea`,
and puts the fold in the panes' points. The top and bottom insets are
each page's, whose bars reach under them. The sheets drawn across a phone
(a menu, a dialog; on the Duo's open display and a tablet NSH shows a menu
as a popup at its trigger, which gets no sides) and the toasts keep the same sides, from the same
numbers: on iOS an overlay's own `env(safe-area-inset-left)` and `-right`
read 0.

An iPad window that is not full screen has the system's window controls
over its top left corner, and iPadOS counts their width in the whole
left inset (66 points on iPadOS 27). `@hatch/ui` tells that inset from
a real one by the region NSH reports for the controls
(`reservedRegions`): an occlusion inside the left inset, the one that
reaches furthest into it, that ends within a bar's height of the top
one. Only what is beside the controls makes room for them: the
sidebar's name, an iOS page's bar, and the top of a page without a bar,
which starts below them. Everything under them, the sheets and the
toasts take the full width. A pane is told whether that corner is its
own (`PaneLayout`'s `corner`), so an App beside the sections, or a page
beside the sidebar, keeps its place. An inset that something further
down the side reaches into as far, or with no such region, stays clear
from top to bottom.

The Apps list has New App, which opens a new chat with the Agent, and a
running App's row menu Reload, which closes the App and opens its live
build at its home. The lists read themselves again (Apps every 30 seconds,
chats every 10, notifications as events tell). The Desk, whose interval may be
off, and an App's details do not, so on a phone pulling them down does what
their Refresh does.

A chat keeps its draft (text, mentions, files) while the user is signed in,
whichever chat or section they go to; values asked for the environment are
not kept. It shows the pictures the user sent, and ends with a card for each
App built in it, which opens the App.

An App's details are pushed from a pinned App's menu on the Desk and from an
App's row menu: its icon, name and description, a Pinned mark, Open, its
status and dates, its address, theme, backend, database and files, and
renaming, pinning, archiving and deleting it. What else the App has is a page
of its own from there, each named by its part of the Web's management page
(`/app/<slug>/manage#schedules`): its versions and deployments, data tables,
scheduled jobs, webhook, keys and values, AI roles, notifications, device
features, the Apps it works with, its API and its documents. An App without
one of them has no row for it. A version, a deployment, a method and a
document have a page each (`#deployments/<id>`, `#deployment-activity/<id>`),
where a version is restored or built again and a deployment's log is followed
as it grows. Other anchors of the Web's page lead to the details. Below are its
source and Git repository to download on a host with `downloads`, and its
slug and id. The webhook's address shows with the App's secret in it, which can
be read at any time; New secret replaces it.
Open from the details opens the App in the Apps section, even one with
nothing deployed, where Apps says why it does not run; the Desk returns
to its tiles. Refresh reads the App again, and a failed refresh keeps the
details with Try again.

Me follows the Mobile app's settings and the Web's account menu: the
user's picture, name and email; the instance's address and the commit it
runs; the language (English or
简体中文, every client's), how a message sent while the Agent works is
delivered (steer or queue), the theme and accent, and this device's notification settings; this app's name,
version and the platform UI's version, with the host's open source
notices; and Sign out (`session.signOut`). It is the Web's Settings too: the
Apps' backends, the Builders with the deployment queue, the Agent Runners and
what the instance runs each have a page (`/settings/backends`, `builder`,
`agent-runner`, `about`), the first three read again every few seconds while
on screen. The account has one too (`/settings/account`): the picture and
nickname, the homepage, the user's background minutes, the
password, the passkeys, the API keys and the active sessions, each
read, saved and failing on its own, and read again when the user is back on
the page. Two of its steps are bound to a browser:
adding a passkey opens the Web's `/passkeys/add` in the system's browser (a
page inside the app has no passkeys), on the web in a tab of its own; and a
new API key has a copy button only where the UI can copy: in a browser, and in
an app with `clipboard.write`. It can be selected everywhere.
The appearance has one (`/settings/appearance`): the user's accent and theme,
and the library of themes everyone on the instance shares, where a theme is
made from a copy, edited and deleted. The instance checks a theme when it is
saved, and what it finds shows at the fields.
The AI providers have one (`/settings/providers`): each provider with its
models, in the order the pickers show them, both switched on and off, moved
and edited there; a provider added from the known ones or by its address;
models found in the catalog, in the provider's own list or typed; the default
models of Apps; and the model catalog with its updates. An API key goes to the
instance and never comes back.
The users have one (`/settings/users`): whether others can sign up, and every
account, which any user can delete but their own. Tailscale has one
(`/settings/tailscale`): it connects the instance to the user's network, says
what is wrong in the user's language and leads to Tailscale's own pages; an
auth key goes to the instance once and never comes back.
The delivery of notifications has one (`/settings/notifications`): the
destinations (devices, webhooks and Apps) and groups of them, the routes that
lead there, the response routes for answers to reply forms, the channels other
services send through, and the push keys of iOS apps with a bundle ID of their
own. A webhook's secret and a channel's token show once, when they are made or
replaced. The Web's dock labels belong to the Web Desk and are left out.

The Desk follows the Web Desk and the Mobile home: a greeting and the
date, the widgets of one dashboard at a time on the grid of the width on
show (the first pinned dashboard unless the user picked another), moved up
into the rows left empty as the Web's grid does (a stored layout keeps the
rows of widgets it no longer shows), page
dots and a switcher between dashboards, a refresh of every widget and the
dashboard's automatic refresh interval (the presets the Web offers), and
the pinned Apps as icon tiles (`IconTileGrid`, as a phone's home screen
lays out Apps), which open in the Apps section (at their route; one that
runs already, as `apps.navigate` says), and whose menu (a right
click, or a held finger on touch screens) opens them, shows their
details or unpins them; Apps can be added (the Apps offered to pin show once both the Apps and the pins are
read, as only then is it known which are pinned). The pinned Apps are also
beside every page, from the same state (`pins-state.ts`): under the sections in
the sidebar, each with a menu that opens it, shows its details or unpins it, and
behind a pin button at the end of the top tabs of a narrow desktop window
(`AppShell`'s `shortcuts`). Their order, names and pages are changed on the Desk.
The bottom tab bar of a phone has no room for them. Unlike the Web's dock, the
list has only what is pinned, not the other Apps that run. The Dashboards page (from the
switcher's Manage dashboards) makes, renames, describes, pins, orders and
deletes dashboards on the Desk's own state, so that the Desk already shows
a change on the way back; the order is changed with Move up and Move down, or by
dragging a row with the mouse. The description of the dashboard on show is above
its widgets. Edit widgets, in the same menu, reads the dashboard and opens its
editor: widgets are added, removed, moved and sized on the desktop, tablet or
mobile layout from each card's menu, with the arrow keys or by dragging (a card
with the mouse, its handle on a touch screen, its corner to size it), and Done
saves it all as one change. The draft outlives the editor's page, not the app. When the dashboard changed
elsewhere it cannot be saved; when an App no longer offers one of its widgets,
the editor marks the widget, and the rest can be saved once it is removed.

Notifications follow the Mobile app's stream: oldest at the top, opening at
the newest, with day dividers, the unread ones marked below a divider with
a jump back to them, quiet low-priority ones grouped, recalled ones as a
line, and ones an edit moved marked where they were.

The unread marker is the instance's, not worked out here. When the section
shows, it keeps the read position the reader's read state gave then, and
asks `GetNotificationReadState` to count from it: `after`
(`notification_id` and `activity_at`, from `read_through_id` and
`read_through_at`), or `after_time` (`read_through_at` alone) for a reader
who had read none yet, whose position is a time with no notification read
at it. Leaving both out means the reader's own position as it stands, so
neither form falls back to it. The count and the first unread one are the
instance's from that position, so they hold after this device (or
another) marks the stream read, and leave out recalled notifications and
the user's own as the read state does; the answer's `read_through_*` stay
the reader's own. Should an instance send no `read_through_at`, the marker
stays as the section opened. An instance from before `after` and
`after_time` ignores them (Connect JSON skips unknown fields) and counts
from the reader's own position without saying so: there the marker goes
once this device marks the stream read, 600 ms after its end shows, or
another device does. Web and Mobile count from the reader's own position.
It asks again, one request at a time with the newest answer kept, after
every `notification.created`, `.updated`, `.deleted` and `.read` event,
every `resync`, every delete or answer made here and every reload of the
stream, and after a read that failed, waiting longer each time (1 s, up
to 30 s) until one answers, the section hides or the screens are let go
(sign-out, another user or instance); a read cancelled that way is not
asked again. The divider stands over
the first unread one once the stream lists it. The jump asks again
first, then loads older pages until that one is listed, asking again
after each page and once more when none is left, so one deleted
meanwhile, or before with the answer still out, gives way to the next.
An answer naming one the stream already knows was deleted (read before
the deletion) is asked again, twice at most. Should one of the jump's
own reads fail, it says the notifications could not load, with Try
again, since the marker may still name one deleted; it says the first
unread one is too far back only after `JUMP_PAGES` pages, or when no page
is left and an answer still names one not listed. A jump belongs to the
marker it began with and to the stream's view: once the section hides or
shows again, or another page (a detail) covers the stream, it ends
without scrolling or a toast, and Try again starts only while the stream
shows.
A notification
that arrives or that an edit moves to the newest while the section shows
counts as unread below, as the instance counts it. Deleted notifications
are remembered only so that a read that began before the deletion never
lists them again. The marker closes when the section hides, and the next
time it shows counts from where the reader has read by then.

Cards and Markdown are
drawn by `@hatch/ui`'s `ContentTree`, and a reply form below the content by
its `ReplyCard`, from the same shared modules the Web and the phone use. The
newest shown for a moment while the app is in use (`lifecycle()` is `active`)
marks the stream read on every device, and the
section's entry shows the unread count. A notification opens its detail
(states, answer, link, summary, source and deliveries), its versions, and
the section's settings (push, above) on a stack. A link to an App on the
instance (`hatch://app/<slug>#route`, or its address on the instance) opens
it in the Apps section at its route, as a pinned App does (one that runs
already at that route is shown as it is); on a host without Apps it opens the App's
page on the instance. A link to a notification opens its detail. A `hatch:` link naming another instance opens that instance's web
page with `url.open`: the platform UI signs in to one instance and cannot
switch to another, where the phone app opens it in the app. Other links open
with `url.open` as chat links do, and scripts and the sign-in handoff never
open.

## The instance's package

A host carries a built-in copy of the platform UI, and each instance serves
a copy that matches its own version, signed by the instance. A host prefers
the instance's copy and falls back to the built-in one. Sign-in and the
instance picker always run the built-in copy.

### One instance per engine

An engine that runs the platform UI serves one instance for its whole life:
the instance of the first session it receives. This is a host rule, and it
is the control that keeps one instance's code away from another instance's
account:

- The host sends an engine `session.get` answers and `session.changed`
  events for that instance's origin only (or `null`).
- To switch to another instance, to the instance picker or to sign-in, the
  host stops the engine and starts the right copy: the other instance's
  package (or the built-in copy where it falls back), or the built-in copy
  for the picker and sign-in (see "The instance picker"). The same holds
  for the built-in copy once it has received a session. Before it stops
  an engine to switch, it ends the engine's App sessions with
  `apps.closed`, reason `signed_out`.
- Stopping an engine ends the App sessions it opened (`apps.open`), as
  `apps.close` would. An `apps.open` whose App session the host creates
  after the stop is ended at once and answered to no one: no App session
  outlives the engine that asked for it, and none reaches another
  instance's engine.
- Switching user on the same instance needs no new engine: the instance is
  already the authority for both accounts, and the UI keys what it stores by
  origin and user. `session.changed` with the other user rebuilds the
  screens.
- **Storage.** Both copies have the same NSH id, so a host that keeps an
  app's storage by id alone would let one instance's code read what the UI
  stored for another. A host keeps the platform UI's storage per instance
  origin: the built-in copy and the instance's copy for one origin share it
  (unread markers survive a fallback), and no engine sees another origin's.
  An engine that has no session yet (sign-in, the picker) gets storage of
  its own, or none.

The UI holds to the same rule (`app/screens/Root.tsx`): it ignores a
session for another origin than its first, stays signed out and sends that
instance nothing. That only keeps a well-behaved UI correct. Code an
instance signed can ignore it, so it does not replace the host rule.

### What the instance serves

The instance's build (`pnpm build:platform-ui`, part of `pnpm build` and
the Docker image) runs `nsh publish` on `app/main.tsx` and keeps the
package's files unsigned in `dist/platform-ui/`. The platform packs and
signs them on request, as it does an App's live package
(`src/server/platform-ui/package.ts`, `docs/app-native-runtime.md`
"Signed packages"):

- **Id `dev.hatch.app.platform-ui`**, the same on every instance and in
  the built-in copy. It is under `dev.hatch.app.*`, so the release key that
  signs App packages signs it. No App can have it: an App's NSH id is
  letters and digits after `dev.hatch.app.`, and this one has a `-`
  (`scripts/identity.ts`).
- **Signed by the active release key**, on the first request after the key
  changes. After a rotation the next request is signed with the new key, at
  the same build. After a revocation the old key's package stops verifying,
  and the next request is signed with the active key.
- **Version** `<release>+hostapi.<major>.<minor>.<commit>`, for example
  `0.1.0+hostapi.1.19.30741956de20` (`dev` for a build without a commit,
  such as a plain `docker build`). `<release>` is the product version
  without its build metadata (a release `1.2.3+build.7` gives `1.2.3`), so
  the version has one `+`. `hostapi` is the contract in
  `app/host/contract.ts` that the UI was built for. The package header
  signs the version, so a host reads the contract from the verified package.
- **Build** is the instance's own counter. It grows by one whenever the
  instance serves a different UI (another instance build), including after
  the instance is rolled back to an older release. A key rotation re-signs
  the same build. A host therefore never sees an older build from
  an instance it trusts.
- **Capabilities**: exactly `platformUiCapabilities()` in
  `scripts/prepare.ts`, the grant of the built-in copy, in the form
  `nsh publish` writes it (empty lists filled in, `false` left out). The
  build takes the grant once for `nsh.json` and its check, so a grant added
  there is signed with no other edit. It reads the published header as
  hosts do (check 5, `scripts/grant.ts`) and refuses a package that grants
  anything else.

### Fetching it

`hatch.platform.v1.ServerService/GetPlatformUiPackage` is a Connect
server-streaming method at `<origin>/api/rpc`. It accepts any valid
credential; a host sends its session token as `Authorization: Bearer`.
The first message is `package`, the description below. The following
messages are `chunk`s of the package bytes, in order. With
`description_only: true` the stream ends after the description. The
`hatch server platform-ui` CLI command reads the same RPC.

| Field                  | Meaning                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `nshAppId`             | `dev.hatch.app.platform-ui`.                                                            |
| `version`              | As above; the package header signs the same string.                                     |
| `build`                | The build number; it never goes back on one instance.                                   |
| `hostApi`              | `{major, minor}`, the contract it was built for: it runs on a host that serves `major`. |
| `commit`, `commitTime` | The instance build's revision, as `GetServerInfo` reports it (absent without one).      |
| `nshVersion`           | The NSH release it was built with; it needs this runtime or newer.                      |
| `sha256`, `size`       | Of the whole package. The SHA-256 is its identity in revocation lists and caches.       |
| `keyId`                | The release key that signed it (see `GetAppRuntimeTrust`).                              |
| `bytecode`             | Whether it carries bytecode for `nshVersion`'s runtime.                                 |

An instance built without the package, or with an unreadable one, answers
`PLATFORM_UI_UNAVAILABLE` (`failed_precondition`). An instance older than
this method answers `unimplemented`. Both are definite. `PLATFORM_UI_CHANGED`
(`aborted`) is transient: during a rolling upgrade another revision began
serving a newer build while this request was signing its own, and asking
again gets the newer one.

### Verifying it

A host starts the instance's package only after every check passes, in
this order:

1. **Bytes.** The downloaded bytes match `size` and `sha256`.
2. **Signature.** The host opens the package in the same per-instance trust
   store it opens App packages with: the roots it trusts for this instance,
   with the newest revocation list it has applied from
   `AppService/GetAppRuntimeTrust` (see "Revocation" for when it fetches
   one). The store refuses a bad signature, a release key the root did
   not certify for this id or one that is revoked, a revoked package, a
   package for a newer NSH runtime than the host's, and a build older than
   one it accepted. It accepts an equal build, which is what a rotation
   re-signs. A package whose minimum runtime is newer than the host's NSH
   runtime is incompatible: the host runs its cached package if that still
   passes, else its built-in copy ("Fallback"). Once the platform builds
   with a newer NSH release, a host on an older one keeps doing so until
   it is updated. The host records a build as accepted only once every
   check below has passed and the package replaces the cached one, so a
   build that a later check refuses never makes the store refuse the cached
   package. Because opening a package in a store records its build there
   (see below), the host makes this check in a throwaway copy of the store. The id is
   the same on every instance, so trust state never crosses instances: one
   instance's builds say nothing about another's.
3. **Identity.** The verified package's id is exactly
   `dev.hatch.app.platform-ui`, and its version equals the description's
   `version`. The version reads as
   `<release>+hostapi.<major>.<minor>.<commit>`, and its `major` and
   `minor` equal `hostApi`.
4. **Host contract.** The host serves `major`, the same rule the UI applies
   to `hello` (see "Contract version"). The minor does not matter. A newer
   minor than the host's only adds optional calls, which the UI checks in
   `capabilities` before it makes them.
5. **Capabilities.** The package's signed header is plain JSON with no key
   twice, and the capabilities it declares are within the host's built-in
   grant as NSH 0.12.0 reads both ("The grant it runs under", "How check 5
   reads capabilities"). A package whose header is anything else, or that
   declares no capabilities, or more, is refused.

After it starts, the UI checks the contract once more at `hello`. A UI that
refuses the host there ("Update the app") counts as a failed check.

The phone cores in `clients/phone-core` implement steps 1, 3, 4 and 5, in Swift
(`HatchAppCore`) and Kotlin (`dev.hatch.app.core`).
`PlatformClient.describePlatformUi` and `downloadPlatformUi` fetch the
package and check its bytes. `downloadPlatformUi` returns the description
and the bytes and writes nothing: the host writes them to a staging file,
opens that in the trust store, runs `PlatformUiCheck`, and moves it into
its cache only when every check passed. `PlatformUiCheck.refusal` takes what the trust
store read from the package, the bytes it verified and the host's grant
(`PlatformUiGrant`, read from the JSON of the built-in copy's
`capabilities`), and makes the identity, contract and capability checks;
it reads the declaration from the package header, which the verified
signature covers.
Step 2 is the NSH trust store, which App packages already use. The iOS
client wires these into its start-up, cache and fallback
(`clients/ios/HatchShellCore`, `PlatformUiPackages` and `InstanceTrust`),
and the Android client does the same in Kotlin
(`clients/android/shell-core`, with the same names).
NSH's `NshTrust.openPackage` records the build as it opens a package (in
Swift and on Android), so each host opens a downloaded package first in a throwaway copy of the
instance's trust store and opens it in the real one only once every check
passed. NSH opens a store trusting no root, so the host keeps the roots of
the last material it applied beside the store, to open its cached package
before the network answers. An instance creates its signing keys on the
first package request, so the host asks for the description before the
trust material, and applies the trust material even when the description
fails, reporting that failure for a retry only once the running package
passed the revocation check. The trust material names no version of its
roots, so a host asks for it and applies it one request at a time for each
instance (`InstanceTrust.refresh` on iOS and Android), across the platform
UI's checks and the Apps' opens: of two answers under way at once, the
older could be applied last and bring back a root the instance dropped. A
caller that waited takes the answer to a request made after it came. The
host checks the running package for revocations in a copy
of the store without the builds accepted since, so a newer build staged for
the next start does not count as a rollback of the one that runs, and it
remembers the digest of a package that failed a check or did not start, so
it does not download it again while the instance serves it. A revocation
of the running package stops its engine before any download: the engine
that replaces it runs the built-in copy and fetches the package the
instance re-signed, which runs from the next start. A failed download is
retried on the schedule of a failed trust fetch. A running package that
cannot be checked (its file is gone or damaged, or the store cannot be
read) counts as revoked, and the trust material applied in a run counts
for the rest of that run even when it cannot be saved: a revocation or a
dropped root that failed to save still stops the package and keeps it from
the next start. The refused digests are kept per build of the app (its
version and a digest of its built-in copy), so a new build checks them
afresh. The desktop host (`clients/desktop`) does the same, with one
difference: a trust store whose state is damaged in both copies NSH keeps
(`nsh-trust.json` and `nsh-trust.json.bak`; one good copy is enough) checks
nothing until the instance's material is applied again, which starts the
store again empty. The builds it had accepted are forgotten, so a rollback is refused
again only from the next build accepted. The phone hosts do not start a
damaged store again. NSH 0.12.0's views report an engine that failed to
start only in their development build, so the desktop host knows the
instance's package did not start only by its missing `hello`: one that
does not call `hello` with a contract major the host serves within 20
seconds counts as not started.

### Caching it

- Keep the last package that passed every check, with its description,
  per instance (the instance's origin). Keep it in the host's own storage,
  never shared with another instance: the iOS client keeps it in its caches
  directory, the Android client in its app files (`filesDir`).
- Download into a staging file and verify it there. Move it into the cache,
  and record its build as accepted in the trust store, only after every
  check passed; never start or cache an unverified file.
- Open the cached package in the trust store every time it starts. A
  revocation list applied since the download refuses a package whose key
  or digest it names.
- Keep the cached package while a fetch fails for a transient reason (see
  below). Drop it when the instance answers definitely that it has none, or
  when it no longer passes the checks.
- A cached file whose bytes no longer match its digest was damaged on
  disk, which says nothing about the instance's package: delete it and
  download the package again, without refusing its digest. The desktop
  host does this, and the iOS host hashes the file against the recorded
  size and SHA-256 before it opens it.

### Starting it

**Sign-in.** Sign-in and the instance picker run the built-in copy: before
sign-in there is no credential to fetch with and no trust to verify
against, and the picker's calls reach every saved instance's session,
which no instance's code may. The host starts the picker from the copy it
bundles, never from a package it fetched, and records that this engine is
the picker; that record, not the package or its grant, is what lets the
engine make the `instances` and `signIn` calls. Once the user is signed
in, the host stops the picker and starts the instance's copy as below.
This is the one-engine rule above: the signed-in engine is a new one.

**At each start for an instance**, the host does not wait on the network
before it shows the UI:

1. It starts the cached package for the instance at once, if one passes
   the checks against the last revocation list it applied, and otherwise
   the built-in copy.
2. In the background it fetches the trust list and asks with
   `description_only: true`, within a short budget of its own (about
   5 seconds; the cores' 30-second request timeout is a ceiling, not the
   budget). The budget is for the instance's answers: a wait for an App's
   open that asks for the trust list first comes on top. It applies the trust list first. If the new list refuses the
   running or cached package, it acts on the revocation (below) and asks
   for the description again, so that a package the instance re-signed
   after a rotation is downloaded even when the first description still
   named the running one. If the `sha256` differs from what runs, it
   downloads and checks the new package.
3. A package that passes takes over at the next safe point: the next
   start, the next switch to this instance, or when the user is not in the
   middle of something (no chat being written, no App open) if the host can
   tell. Never under the user: a download that finishes mid-session does
   not replace the running UI.

**Revocation.** A revocation list that refuses the running package, by
its key or its digest, stops that engine as soon as the host applies the
list, mid-session or not: a revoked package must not keep the user's
session token. The host drops the cached package and starts the built-in
copy, or a newly verified package. This is the one change that does not
wait for a safe point. A revoked package can therefore run from a start
until the background trust fetch lands: while the instance is reachable,
within the budget above plus the time an App's open under way takes to
fetch and apply the list first. A trust fetch that fails is retried while the engine
runs, 5 seconds after the failure and then at most a minute apart, and at
once when the host sees the network come back or the app return to the
foreground. So once the instance is reachable again, a revoked package runs
at most about a minute more. Until then, the host runs on the last list it
applied, as it does for App packages. An App's open applies the instance's
trust material to the same store: when it applies a newer revocation list
or drops a root, the host checks the running package at once, or once
more after a check under way, which may have read the trust before. The
iOS and desktop hosts also check it against the store on the device at once, so a
revocation the App's open applied stops the package even when the
instance does not answer the check that follows; a package it can no
longer check there (its file was purged) stops too, as in a refresh.

The hosts check the native Apps and widgets that run whenever
they apply a newer revocation list or drop a root, against the store on the
device: one whose package is refused, or can no longer be checked, ends with
`closed`. Opening it again downloads the re-signed package, or says that the
signature check failed. A newer build does not end the one that runs.

**Calls under way when an App ends.** A call an App made
before its session ended still finishes on the instance, though its answer
reaches no one: the user may have closed the App right after they saved in it.
The token is gone from the App at once, so it can start no other. A wait for
data changes (`hatch.data.events`) ends with the session.

**The instance's copy wins** whenever it passes the checks, even when it is
older than the host's built-in copy: it is the UI that matches the
instance's API. Only the host contract decides whether it can run.

**Fallback**, without telling the user:

| What happened                                                                                                   | Run                                                       | The cached package      |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------- |
| `PLATFORM_UI_UNAVAILABLE`, or `unimplemented` or `not_found` (an instance older than the method)                | the built-in copy                                         | drop it for this origin |
| A description whose `size`, or a download, is over 64 MiB (its digest is refused like a failed check)           | the cached package if it passes the checks, else built-in | keep it                 |
| The instance unreachable, a timeout, a broken stream, `PLATFORM_UI_CHANGED` or another retryable error          | the cached package if it passes the checks, else built-in | keep it                 |
| A check failed (bytes, signature, identity, host contract, capabilities), or the UI refused the host at `hello` | the cached package if it still passes, else built-in      | drop it if it fails too |
| The engine failed to start the instance's package                                                               | the built-in copy                                         | drop it                 |

A 404 without a Connect code counts as `not_found` on the phone hosts. The
desktop host takes only the instance's own `not_found` code as definite and
asks again after a 404 without one, which may be a proxy's page.

A fallback changes the cache at once and the running UI only at a safe
point (above), except a revocation, which stops the engine at once: an
answer that drops this origin's cache leaves the engine
already running untouched, and the next start or switch to this instance
runs the built-in copy.

`PLATFORM_UI_CHANGED` means the instance began serving another build while
answering (a rolling upgrade); asking again gets the newer one. The host
fetches again on the next start or the next switch to this instance. It
never starts an unverified package, and it never falls back from the
built-in copy to anything else.

### Operating it

- `HATCH_PLATFORM_UI_DIR` points the platform at the package input
  elsewhere than its own `dist/platform-ui/` (relative paths are against
  the repository root). The image and `pnpm build` need no setting.
- Under `pnpm dev` the platform serves whatever `dist/platform-ui/` holds,
  as if it matched the running source. Run `pnpm build:platform-ui` after
  changing `packages/hatch-platform-ui`, or remove the directory to serve
  nothing (`PLATFORM_UI_UNAVAILABLE`).
- The build counter lives in the database (`platform_config`
  `platformUi.package`). Restoring an older backup lowers it. Hosts that
  took a newer build refuse the lower ones and stay on their cached or
  built-in copy until the counter reaches the build they accepted, and
  they accept an equal build whichever UI it holds. So after restoring a
  backup, and before starting the platform again, raise `build` in that
  setting above the highest build hosts may have accepted, keeping its
  `inputDigest`. With the platform stopped, no request takes the counter
  meanwhile.

### The grant it runs under

A host runs both copies of the platform UI under an explicit NSH grant
that the host owns: the `capabilities` of its own built-in copy's
`nsh.json`, which is `platformUiCapabilities()` in `scripts/prepare.ts` as
the host was built from it. The host keeps that grant with the built-in
copy. It never starts the platform UI without a grant, because NSH then
gives a package everything it declared, and it never uses the served
package's declaration as the grant. NSH lets a package do only what both
its declaration and the grant allow. So an instance, even one that signs a
package declaring files, processes or the clipboard, cannot give its UI
more on a device than the host's own copy has. A host may narrow the grant
for one instance's engine (for example `network.hosts` to that instance),
never widen it, with one exception.

The exception is `fs.read` on the desktops, for the files a user pastes or
drops into a chat. NSH opens such a file at its exact path whatever the app
declares, but only within the host's grant, and the user may take one from
any folder. So the desktop host grants a signed-in engine `fs.read: ["/"]`
(on Windows every local drive, and no network share: the UI says so on the
attachment). The declaration stays empty: the built-in copy declares no
files, check 5 refuses a package that declares any, and the host also
clears `fs` in a served package's declaration before it starts it. So the
engine reads what the user handed it and no other file, not those beside it
or in a dropped folder, and writes none. The picker is granted no files.
What the user chooses in NSH's open dialogs (`FileDialog.openFile`,
`openFolder` and their plural forms) is handed over the same way, a folder
with everything below it, and this grant covers that as well; the UI uses
none of them. A destination chosen in `FileDialog.saveFile` cannot be
written, because the grant names no `fs.write`.

Check 5 compares the package's declaration with this built-in grant,
before any narrowing, and refuses a package that declares more, so a host
does not run a UI that expects something it would not get. Narrowing
applies only to the engine the host starts once the checks pass.

A new grant the platform UI needs, such as `webview.runtimeOrigin` for the
Desk's web widgets, reaches devices only with a host update: the grant
comes from the source the host was built from. Such a change goes with a
host contract minor, since the host also has to serve what the grant is
for. An instance whose package declares a grant the host lacks fails
check 5. The host then runs its cached package if that still passes, else
the built-in copy. It never runs the newer package without that grant.

### How check 5 reads capabilities

Check 5 reads the header with a strict JSON reader of its own
(`scripts/grant.ts`, `StrictJSON` in Swift, `StrictJson` in Kotlin), not
the platform's. Readers disagree on JSON that RFC 8259 does not settle:
Darwin's `JSONSerialization` keeps the first copy of a key, NSH's
`serde_json` the last, Android's org.json the last and the JVM's refuses
it; org.json also takes comments, single quotes and `=`. So a header with
a key twice at any depth (compared after escapes are decoded, by Unicode
scalar), a byte order mark, invalid UTF-8, a lone surrogate, more than 127
nested containers (`serde_json`'s limit, as NSH reads the header) or
anything beyond plain JSON is refused, whatever NSH would make of it.

It then compares the declaration with the grant leaf by leaf, as NSH 0.12.0
reads each (`nsh-core` `access.rs`, `Capabilities::parse` and the
`allows` checks). NSH runs an app with what both its declaration and its
grant allow, and an empty or absent leaf means nothing in some places and
everything in others:

| Leaf                                                                                                                                                                                                                   | Absent or empty                                                                                       | Covered when                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `statusBar`, `clipboard`, `picker`, `share`, `speech`, `notifications`, `audio`, `mediaSession`, `mediaLibrary`, `application`, `homeDir`, `process.exit`, `webview.input`, `webview.runtimeOrigin`, `windows.overlay` | `false`                                                                                               | `false`, or `true` in the grant                                                                                                                           |
| `process.execute`, `process.env`, `fs.read`, `fs.write`, `network.sockets`, `webview.media`                                                                                                                            | none                                                                                                  | every item is in the grant's list; `*` and path prefixes are not patterns here                                                                            |
| `network.hosts`, `webview.hosts`                                                                                                                                                                                       | none                                                                                                  | every pattern is in the grant's list, or the grant's has `*`                                                                                              |
| `network.http`                                                                                                                                                                                                         | none (inside an entry, empty `methods`, `schemes`, `paths` and `pathPrefixes` and no `port` mean any) | each entry's `host` is in the grant's `network.hosts` (or that has `*`), or the grant has the same entry, written alike                                   |
| `host` (`true`: `["*"]`; `false`: none)                                                                                                                                                                                | none                                                                                                  | every name is in the grant's list, or under a grant prefix ending in `*` (a declared prefix needs a grant prefix it starts with)                          |
| `webview` (the section)                                                                                                                                                                                                | no web views; present, even `{}`, web views on the hosts listed                                       | the grant has `webview`                                                                                                                                   |
| `openUrl` (`false`: none; `true`, `{}` or `schemes: []`: every scheme)                                                                                                                                                 | none                                                                                                  | none declared; or the grant allows every scheme; or both list schemes and every declared one (lower-cased) is in the grant's                              |
| `windows` (`false`: none; `true` or `{}`: every kind but overlays, every level but `screenSaver`, any number)                                                                                                          | no window of the app's own; present, even `{ "max": 0 }`, a grant (levels for the main window)        | the grant has `windows`, and each of its leaves below is covered                                                                                          |
| `windows.kinds`                                                                                                                                                                                                        | every one                                                                                             | the grant's is empty (every one), or both list and every declared one is in the grant's                                                                   |
| `windows.levels`                                                                                                                                                                                                       | every one but `screenSaver`                                                                           | the grant's is empty (every one but `screenSaver`) and the declaration does not list `screenSaver`, or both list and every declared one is in the grant's |
| `windows.max`                                                                                                                                                                                                          | any number                                                                                            | the grant has none, or the declaration has one no larger                                                                                                  |

Absent sections `network`, `process` and `fs` grant nothing. A declaration
NSH 0.12.0 would not read whole is refused at that path: an unknown
capability or key (`bluetooth`, `fs.exec`), a value of another type
(`clipboard: "yes"`, `null`, `windows.max: 1.5`), no object at all, or a
value NSH's parse refuses. Those are a window kind or level, web view
media, a URL scheme, a host pattern, a socket, an executable, an
environment name, a path root or a host function name that NSH does not
accept, and an `http` entry with a field NSH does not read (`methods:
true`, `port: 0`, `schemes: "ftp"`, a path that does not start with `/` or
has a `.` or `..` segment), which is refused whole at `network.http`.
Values are read as NSH reads them on a Unix-like host, where a rooted path
starts with `/`. NSH itself would drop some of what it cannot read, but the
check does not depend on the version a host runs.

Some refusals are stricter than NSH. A narrower path root, or an `http`
entry that narrows a granted one, is refused rather than compared by
meaning. A value NSH rewrites is covered only by the same spelling: NSH
trims and lower-cases host patterns and sockets, upper-cases methods and
reads one string as a list of one.

`packages/hatch-platform-ui/grant-vectors.json` holds the keys NSH reads
and the vectors all four readers run (TypeScript, Swift, Kotlin and Rust).
`packages/hatch-nshpkg`'s `tests/platform_ui_grant.rs` checks every
capability vector against NSH 0.12.0 itself: a vector check 5 covers must
allow nothing beyond its grant through NSH's own permission checks, one it
refuses as wider must allow something, and the keys NSH names for an
unknown one must equal the file's. It also reads every header vector with
`serde_json`, as NSH does, and requires exactly the `unreadable` ones to
fail. The test pins `nsh-core` on its own and requires its version to
equal `nsh-package`'s and the platform's `NSH_VERSION`, so moving the
platform to another NSH release fails that test until this table, the four
readers and the vectors are checked against the new `access.rs`.

### What the platform UI may do

Both copies get the `hatch.host.*` calls, which carry the user's session
token. The host answers them only for an engine it started as the platform
UI, from the built-in copy or from a package that passed the checks above.
It decides this from how it started the engine, never from the
capabilities a package declares. The instance picker's calls go
further: only the engine the host started as the picker, from its built-in
copy and with no session, gets them; a signed-in engine of either copy may
only ask for the picker (`instances.choose`). See "The instance picker". An App package is never the platform UI:
a host refuses an App package whose id is `dev.hatch.app.platform-ui`, and
App engines get no `hatch.host.*` calls. The instance is the authority for
the account in either case. It can already act as the user, so serving
the UI that holds the user's token gives it nothing new.

## Known gaps

`@hatch/ui` shows a few words of its own (Back, Cancel, Close, OK,
Loading, the sidebar toggle and the like); the platform UI gives them in
the user's language with `setLabels`. The screen reader names of a card's
step states (`@hatch/ui/card`, shared with the Web) stay in English.

An instance tells no one its version before sign-in, so the picker learns
that an instance is too new or too old for the app only once the user
approved the sign-in (the host then revokes that session). A saved
instance that becomes too new later, after an upgrade, runs the host's
built-in copy (the fallback table above) without saying so.

On a host whose `hello` gives no `language` (one older than minor 13), the UI
shows the device's language in the picker and until `GetInterfacePreferences`
answers after sign-in: it keeps no copy of the user's language itself. The
React UI cannot go back to following the browser; Me and
`hatch preferences set --clear-language` can.

A link to another page of a running App starts the App again on the native
hosts, and what the user typed in it is lost: only the page host moves inside
the running App (`apps.route`).

Not in this slice:

- the Desk's tiles and widgets laid out around a fold (they flow across
  it as on a display that does not fold);
- the whole contract in every host: the dev harness's mock host plays
  it but pages, commands, `standalone`, `menuBar`, `servers`, `covered` and `chat.text`, the iOS host (`clients/ios`) serves it all but camera
  capture, the Android host (`clients/android`) all but camera capture
  and push so far (neither has `chat.text`, which only a browser page's host needs, nor lists `commands`, but for the phone app of one
  App, nor makes applications of one App, `standalone`, nor has a menu bar, `menuBar`;
  the iOS host shows no App full screen yet, and has no `actions`, as Shortcuts has them), and the desktop host (`clients/desktop`) the
  picker, sign-in, the instance's package, announcements, App sessions,
  widgets, links, downloads, notifications, pages of the instance,
  the menu and, on macOS, applications of one App, the menu bar, an App in
  full screen, consents and the Apps' servers. Only the page host (`clients/web`) lists
  `widgets.web` and `apps.route`;
- keeping each web widget's website data in its own view on Android
  (NSH's `incognito` does not there): the host clears WebView's default
  profile between accounts instead (see web widgets);
- revoking the Expo app's sessions on Android: the Android app installs
  beside it under an id and key of its own (the Expo app's Release was
  signed with React Native's public debug key, which this app must not
  share), so it cannot read the Expo app's tokens; users sign out in the
  Expo app before uninstalling it (the iOS app revokes them, it replaces
  the Expo app in place);
- navigations inside a frame of a web App on Android: WebView reports
  none to the host, so only the page's own CSP rules them;
- screens of the UI's own for managing an App (deployments, grants, data)
  and for the instance's users: both are pages of the web.
