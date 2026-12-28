# A server on the device

Read this reference when other devices on the user's network should reach a
native App directly: a page a phone opens to send a note or a file to the Mac,
a home-automation box that calls a fixed address, a script. For requests from
the internet, or from a service that calls the App whether or not a computer is
on, use a webhook ([Backend integrations](backend-integrations.md)).

**What the handler does, it does as the user, whoever sent the request.** The
App runs with the user's session, so a request from outside must only ever
reach the few things you chose for it:

- Answer a fixed list of methods and paths, and 404 for the rest. Never pass a
  path, a method, an id of a record or a query from a request on to the
  backend or a Data Table unchecked.
- Change nothing for a `GET`: a page of another site can make a browser on the
  network send one. Use `POST` for whatever changes something.
- Check what comes in (lengths, types, allowed values) as for any stranger's
  input, and escape it before it goes into HTML.
- Never answer with more than the page needs, and never with a secret: it is
  plain HTTP, which others on the network may read.
- `request.from` proves nothing about who asks.

## Declaring

Declare `device-http` in `app.native`; the user grants it on the App's manage
page (see [Native capabilities](native-capabilities.md)). Hatch for Mac, for
iPhone and iPad and for Android offer it. The App must work without it on
Windows and the web.

```ts
native: ['device-http']; // only who has the server's link
native: [{ id: 'device-http', params: { access: ['open'] } }]; // may also let everyone in
```

Keep to the link. Declare `open` only when the user has a device that can call
nothing but a fixed address without a key, and tell them that then everyone
on the network may ask the App.

## Starting it

```tsx
import { HostCallError, createAppDataClient, native } from '@hatch/app/native';
import {
  deviceServer,
  useDeviceServer,
  type DeviceRequest,
  type DeviceResponse,
  type DeviceServer,
} from '@hatch/app/native/http-server';
import { Button, Page, Text, Toast, signal } from '@hatch/ui';
import type schema from '../data/schema.ts';

const data = createAppDataClient<typeof schema>();

const PAGE = `<!doctype html><meta name="viewport" content="width=device-width">
<title>Drop a note</title>
<form method="post" action="/notes">
  <textarea name="text" maxlength="2000" required></textarea><button>Send</button>
</form>`;

async function answer(request: DeviceRequest): Promise<DeviceResponse> {
  if (request.method === 'GET' && request.path === '/') return { html: PAGE };
  if (request.method === 'POST' && request.path === '/notes') {
    const text = new URLSearchParams(request.text()).get('text')?.trim() ?? '';
    if (!text || text.length > 2000) return { status: 400, text: 'No note.' };
    await data.insert('notes', { text });
    return { status: 303, headers: { Location: '/' } };
  }
  return { status: 404, text: 'Not found' };
}

const can = signal(false);
let server: DeviceServer | undefined;
native.supports('device-http').then((yes) => can.set(yes));

// Hatch started again: so does the server the user had on.
deviceServer
  .resume(answer)
  .then((resumed) => {
    server = resumed ?? undefined;
  })
  .catch((cause) => console.error('The server did not start again:', cause));

async function share() {
  try {
    server = await deviceServer.start(answer, { background: true });
  } catch (cause) {
    if (!(cause instanceof HostCallError)) throw cause;
    // They said no: say what will not work, and leave it at that.
    if (cause.code === 'not_consented') return;
    Toast.error('Could not start sharing', cause.message);
  }
}

function Share() {
  const state = useDeviceServer();
  return (
    <Page title="Drop a note">
      {state().link ? <Text selectable>{state().link}</Text> : null}
      {can() ? (
        <Button
          label={state().running ? 'Stop sharing' : 'Share'}
          onPress={() => (state().running ? server?.stop() : share())}
        />
      ) : null}
    </Page>
  );
}
```

- Start it as the user presses something. The first `start` asks them whether
  the App may answer others, and the first with `access: 'open'` asks again; it
  waits for their answer. After a no it fails with `not_consented`, and this
  run of the App is not asked again.
- `link` carries the key: show it, let the user copy it, or draw it as a QR
  code for a phone: in a component of `app/custom/`, an `Image` of `nsh` whose
  `src` is `data:image/svg+xml,` and the encoded SVG of a package such as
  `uqr` (`renderSVG(link, { border: 2 })`). It changes with the network, so
  always show the one `useDeviceServer()` has now, never a kept copy.
- A server ends with the App. One the user wants on whenever the App is open,
  start as it opens: once allowed, that asks nothing, and it waits until the App
  shows. An App that left the screen gets `not_in_front`; that also comes when
  the question went away unanswered.
- Call `resume` in every App that uses `background: true`, as the code starts
  and outside any component. When Hatch starts, it starts the App without a
  window if its server was on as Hatch quit, and ends it again after half a
  minute without a server. `resume` gives `null` when there is nothing to
  resume, also on a phone and on the web. It needs no note of your own of
  whether the server was on: the user may have stopped it in Hatch.
- `background: true` keeps the server, and the App, going off screen until the
  user closes the App or presses "Stop server" in Hatch. Ask for it only when
  others need the App while the user does something else; without it the server
  pauses and comes back with the App. At most 6 Apps on a Mac and 2 on an
  Android device do that, then `start` fails with `too_many`.
- On an iPhone or iPad a server answers only while the App is on screen, with
  `background` too (`inBackground` stays false), and the device does not lock
  itself meanwhile. Say so in the App, and do not build something there that has
  to be reached at any time: use a Mac, or a webhook.
- On an Android device one with `background: true` goes on until the user stops
  it, there or in Hatch's notification, or swipes Hatch away, and does not start
  again by itself. Android 17 asks the user once whether Hatch may reach the
  local network; after a no `start` fails with `system_denied`: tell them that
  the phone's settings for Hatch turn it on ("Nearby devices").
- When `running` is true and `link` is `null`, `reason` says why nobody
  reaches it: `no-network`, `off-screen`, `network-changed` (an `open` one
  waits until the App is on screen again), `unconfirmed` (the instance does not
  answer whether it is still granted), or another. Show that instead of an
  old link.
- `renewLink()` makes a new key, for when a link went to the wrong person:
  every link given away before stops working. A browser that opened a link also
  sends its key to any other HTTP service on that Mac it visits (Hatch hides it
  from Apps); a new link ends a key that got out that way too.
- `port` is a wish (1024 to 65535) for devices with a fixed address in their
  settings. Without it the App keeps the port it had. Show the address it got.

## Requests and answers

- `request` has `method`, `path`, `query` (`URLSearchParams`), `headers` (names
  in small letters), `from`, `text()`, `json()` and `bytes()`. A body that is no
  JSON answers with 400 by itself.
- Answer with one of `html`, `text`, `json` or `bytes`, and `status` and
  `headers` where needed. No streams, WebSockets or server-sent events.
- A request has at most 1 MiB and an answer 4 MiB. The handler has 25 seconds,
  and 8 requests run at once, then others get 503. One that throws answers 500
  without the reason, which goes to the App's log.
- `request.signal` aborts once nobody waits any more: the sender hung up, or
  the time is over. The request counts among the 8 until the handler returns,
  2 minutes at most: after that another one runs beside a handler that still
  does. So check `request.signal.aborted` in loops and between the steps of what
  takes long. A call to the App's own server that is under way goes on.
- No cookies: `request.headers` has none and `Set-Cookie` is not sent, since a
  browser sends a cookie to every server on the Mac. A page that needs a session
  keeps a token in `localStorage` and sends it in a header such as `X-Session`
  (`request.headers['x-session']`); not in `Authorization`, where Hatch looks for
  the key of the link.
- Hatch lets no other site show the App's pages in a frame. A
  `Content-Security-Policy` of your own keeps that unless it names
  `frame-ancestors`.
- Hatch keeps the key to itself and refuses pages of other sites (CORS headers
  the App sets are dropped), so a page's own scripts can `fetch('/…')` without
  one. A script elsewhere sends `Authorization: Bearer <key>`, the `key` of the
  link.
- A page served this way has no service worker, camera or clipboard: browsers
  keep those for HTTPS.

Test it with a phone or a second computer on the same Wi-Fi. If nothing
answers, the Mac's firewall may block Hatch, or the network keeps its devices
apart, as guest networks do.
