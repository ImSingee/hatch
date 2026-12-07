# Platform UI and its host

`packages/hatch-platform-ui` (`@hatch/platform-ui`) is the Hatch platform UI
written in NSH TSX with `@hatch/ui`. A native app (the desktop, iOS and
Android shells) embeds it as a built-in bundle and answers the `hatch.host.*`
calls below; the UI talks to the instance itself, as the Mobile app does.
This first slice has the Agent screens: the chat list and a chat.

This document is the contract for anyone writing a host. The types and
validators are in `app/host/contract.ts`; keep the two in step.

## Layout

| Path                     | What it is                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `app/main.tsx`           | The built-in bundle: connects to the native host over `hatch.host.*` (`app/host/bridge.ts`).                                   |
| `app/dev.tsx`            | The dev harness: the same screens with a mock host (`app/dev/mock-host.ts`) signed in to a local instance.                     |
| `app/host/`              | The contract, the `HostApi` the screens use, the bridge and the attachment picker.                                             |
| `app/core/`              | Instance access (Connect JSON, run routes, the event stream), chat state and the transcript.                                   |
| `app/screens/`           | `Root` (host and sign-in state), `Agent` (list and detail), `Chat`.                                                            |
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
- The other `test/*.test.ts` files are unit tests of the contract
  validators, the transcript, session paging and locale parity.

`nsh test --target ios|macos` cannot play a host, so screenshots on a real
host come from `app/dev.tsx` against a local instance.

## Contract version

The UI sends its contract version first; the host answers the range of
majors it serves and the optional calls it implements.

- **Major 1**, minor 0. A host that serves no range including 1 gets no
  screens: the UI shows "Update the app" and makes no other `hatch.host.*`
  call. The library calls below are not versioned and may still come.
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
{ contract: { major: 1, minor: 0 }, ui: '0.1.0' }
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
request while signed out. Every request carries the token, so the origin
must be HTTPS; plain `http://` is taken only for `localhost`, `127.0.0.1`
and `[::1]`, which never leave the device, as in the Mobile app. Any other
`http://` origin is an invalid answer.

#### `hatch.host.session.expired` (post)

The instance refused the token (HTTP 401). Payload:
`{ origin: string; token: string }`, the refused pair, posted once per
token. The host signs in again (or signs out) and sends
`hatch.host.session.changed`.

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
percent-encoded after decoding, or the instance's sign-in handoff
(`/api/auth/handoffs/`). A host may still refuse a link it does not open.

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

#### `hatch.host.apps.open`, `apps.attach`, `apps.close` (capabilities `apps.open`, `apps.attach`, `apps.close`)

Running an App from the platform UI. These are defined for the Apps slice;
this slice does not call them.

- `apps.open`: `{ appId: string; route: string }` → `{ sessionId: string }`.
- `apps.attach`: `{ sessionId: string; viewId: string }`. Shows the running
  App session in the host view with that `id`, which the UI renders.
- `apps.close`: `{ sessionId: string }`.

### Events

| Event                        | Payload                                                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `hatch.host.session.changed` | The `session.get` answer: a new token for the same user keeps the screens; another user or instance rebuilds them; `null` signs out. |
| `hatch.host.apps.closed`     | `{ sessionId: string; reason: 'closed' \| 'crashed' }`. Not used yet.                                                                |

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
  `DeleteSession`, `GetModelCatalog`.
- The run routes under `/api/agent/*`, which the Mobile app also uses:
  start a run, cancel it, answer a question, upload attachments, and follow
  the event stream (`GET /api/agent/runs/:id/events?after=<seq>`), which
  resumes after the last sequence number when the connection breaks.

Unread state is per device. The UI stores in NSH storage when each chat
was last opened on this device, keyed by origin and user. A chat is unread
when it changed after that time and is not open. The first run stores a
baseline, so a fresh install shows nothing as unread.

## Navigation

The Agent section is one `ListDetailPage`: the chat list and the open chat
side by side on wide windows, and a pushed page on narrow ones. Each
platform's look comes from `@hatch/ui`. Row actions are a context menu on
desktop and web, and swipe actions on iOS and Android. There is no
`AppShell` yet, because this slice has one section.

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
- notifications, Apps, Desk and settings.
