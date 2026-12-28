# An HTTP server on the device

A native App that holds the `device-http` capability answers HTTP requests
that other devices on the same network send to the device it runs on
(`@hatch/app/native/http-server`): a phone's browser, a home-automation box,
a script. Requests from the internet come in by the App's
[webhook](app-webhooks.md) instead.

Hatch listens, not the App. It judges who asks, hands the App what it let in,
and sends the App's answer back.

| Piece                                                | Where                                                                                                            |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| App API                                              | `sdk-internal/app/src/native-http-server.ts`; for App authors `skills/building-apps/references/device-server.md` |
| Shared cases, for every shell's core                 | `clients/phone-core/fixtures/device-http/requests.json`, `answers.json`                                               |
| Who gets in, what the App hears and may answer       | `apps/device_http/check.rs` in `clients/desktop/crates/core/src`                                                 |
| When it listens, connections, limits, keys, networks | `apps/device_http.rs`, `device_http/{serve,keys,net}.rs` there                                                   |
| Which Apps start again with Hatch                    | `device_http/restarts.rs` there                                                                                  |
| Grant, consent, sessions, Apps kept running          | `apps/sessions/serving.rs`, `apps/consent.rs`, `apps/ledger.rs`, `host/serving.rs` there                         |
| The question, App Nap                                | `platform/macos_serving.rs` in `clients/desktop/app/src`                                                         |
| The same on iOS                                      | `DeviceHttp*.swift` and `CLLHTTP` in `clients/ios/HatchShellCore/Sources`                                        |
| The same on Android                                  | `DeviceHttp*.kt` in `clients/android/shell-core/src/main`; `Servers.kt`, `ServerService.kt` in the app           |

Hatch for Mac, the iOS app and the Android app offer it. What follows holds for
all of them, and [On iOS](#on-ios) and [On Android](#on-android) say where those
two differ. `device-http` is sensitive: besides the platform's grant, the user allows it per App on each device
([Device consent](app-native-runtime.md)), and takes it back in Me, "App
permissions".

## Who may reach it

|          | `link` (default)                               | `open`                       |
| -------- | ---------------------------------------------- | ---------------------------- |
| Declared | `device-http`                                  | its param `access: ['open']` |
| Who      | who has the server's link, with a key          | every device on the network  |
| For      | the user's phone, their family, a script       | devices that can send no key |
| Consent  | for `link`; the first `open` asks another time | covers `link`, which is less |

`open` needs all three: declared by the App, granted with that value, and
allowed by the device's user.

Hatch checks each request, in this order, before the App hears of it:

1. **Near only.** It listens on the addresses of the Wi-Fi and Ethernet
   interfaces, never on `0.0.0.0`, and takes no connection whose sender is
   outside that interface's own network. VPN interfaces (Tailscale's too) and
   phone lines get no listener. IPv4 only.
2. **Host.** The one `Host` header must be the address and port the request
   came to, else 421. A name that someone points at the device (DNS
   rebinding) does not get a page of theirs in.
3. **Origin.** Any `Origin` but the server's own gets 403, with `open` too,
   and `null` is another. A web page the user visits makes the App do
   nothing. Hatch sends no CORS headers and drops the App's.
4. **Key** (`link`). 128 random bits per App, account, instance and device,
   kept with the account's data (`device-http.json`, readable by the user
   only) and compared in constant time. It comes as `?key=`, as
   `Authorization: Bearer`, or as a cookie, else 401. A `GET` with `?key=`
   whose `Accept` names `text/html`, as a browser opening the link sends it, is
   answered with the cookie (`HttpOnly`, `SameSite=Lax`, named by port) and a
   redirect to the address without the key.
5. **Size.** `Transfer-Encoding` gets 411, a body over 1 MiB 413.

The App never gets the key: not in the query, the headers, a `Referer` or a
cookie.

An App's server gets no cookies and sets none: `Cookie` is taken out of the
request and `Set-Cookie` out of the answer, whatever the names. A browser sends
a host's cookies to all its ports, so an App would hear those of other Apps'
servers and of every other service on the device, and could set ones they read.
A page that needs a session keeps a token in `localStorage`, which belongs to
one port, and sends it in a header of its own such as `X-Session`. Not in
`Authorization`: that is where Hatch looks for its key.

The log has the method, the status and the sender of a request, never its
path, its body or the key.

**What stays open.** It is plain HTTP: who can listen in on the network reads
what is sent, the key included, and the question says so. A sender's address
proves nothing. With `open`, a page of another site can make a browser on the
network send a plain `GET` without an `Origin`; it cannot read the answer, and
a `GET` must change nothing.

A browser that opened a `link` server's link keeps the key as a cookie, and
sends it to every port of that address. So an HTTP service on the same Mac that
is not Hatch's, and is in somebody else's hands, reads the key once that browser
visits it. With it they can send the App requests as whoever has the link can,
from any device that reaches the Mac. Hatch's Apps never see it. Renewing the
link ends a key that got out, and so does taking back the consent. The key is
not tied to the visitor's address: a phone that changes networks would lose the
page, and a visitor from the same address would still get in.

Hatch adds `Referrer-Policy: same-origin` to every answer (with `no-referrer`
a browser would send the App's own forms with `Origin: null`) and
`X-Frame-Options: SAMEORIGIN` unless the App sets that or a
`Content-Security-Policy` with `frame-ancestors`.

## Contract

Host calls `hatch.native.device-http.<method>`; answers are the usual envelope.

| Method      | Arguments                                                            | Answer                    | Needs consent |
| ----------- | -------------------------------------------------------------------- | ------------------------- | ------------- |
| `start`     | `{ access?: 'link' \| 'open', background?: boolean, port?: number }` | the state                 | yes           |
| `stop`      |                                                                      |                           | no            |
| `status`    |                                                                      | the state, and `restarts` | no            |
| `renewLink` |                                                                      | the state                 | yes           |
| `respond`   | `{ requestId, status, headers, body, encoding: 'utf8' \| 'base64' }` |                           | no            |

The state: `{ running, link, addresses, port, reason, inBackground }`.
`restarts` is the access (`link`, `open`) of the server the App may start
again now, off screen too ([Starting again with Hatch](#starting-again-with-hatch)),
or `null`.

| Event                              | Payload                                                                     |
| ---------------------------------- | --------------------------------------------------------------------------- |
| `hatch.native.device-http.request` | `{ requestId, method, path, query, headers, body, encoding, from, access }` |
| `hatch.native.device-http.left`    | `{ requestId }`: nobody waits for the answer to it any more                 |
| `hatch.native.device-http.changed` | the state, when it is another one than the App was told last                |

- `running` is true while the App has a server, also one that waits; then
  `link` is `null`, `addresses` is empty and `reason` says why: `no-network`,
  `off-screen` (it has no `background`), `network-changed` (below),
  `no-port` (none could be had) or `unconfirmed` (below).
- `port` is a wish, 1024 to 65535. Another one is used when it is taken.
  Without it the App gets the port it had last.
- `start` while a server runs gives it the new options. With other access or
  another port the open connections end first. A `start` that fails leaves the
  server as it was, but for one that finds no port at all: that ends it. What
  the user allowed before it failed stays allowed. The SDK makes one `start`
  after another, and leaves requests to the handler of before until the new one
  is let in.
- A request's `access` is what let its sender in. Requests by the new access may
  come before `start` is answered, so the SDK gives each to a handler that was
  started with that access, never to another: one for `link` may answer with
  what only those who have the link should read.
- `start` asks the user when they have not allowed that access yet, and so
  has no time limit. It fails with `permission_denied` (`open` without the
  grant for it), `not_consented`, `not_in_front`, `too_many`, `system_denied`
  (Android 17: the user did not let Hatch reach the local network) or
  `invalid_argument`. It needs the App on screen, also when nothing is asked:
  an App whose server the user just stopped does not start it again behind
  them. An App that was just opened calls it before the UI shows it: the call
  waits for that, at most 15 seconds. One that left the screen is refused at
  once. The one exception is the server that `restarts` names.
- `renewLink` makes another key. Every link and cookie given away before is
  worth nothing from then on, also for a request whose body is still coming in;
  one the App already has is still answered. When the disk refuses the new key
  the call fails, and the link of before stays.
- An answer the shell cannot send (a header that is none, a body over 4 MiB)
  fails `respond` with `invalid_argument`, and the sender gets 500. One whose
  sender left, or that came after the 25 seconds, fails it with `not_found`.
  The App has to `respond` all the same: until then the request counts among
  the 8 it works on.
- `left` comes when the sender hung up (one that closes only its sending side
  did too), when their 25 seconds are over and when the server stopped under
  the request. The SDK aborts `request.signal`, so that a handler can stop too,
  and calls `status`: an App from which nothing at all is heard within 10
  seconds of `left` has an engine that stopped or hangs, and its server ends.

## Limits

|                                           |                                                   |
| ----------------------------------------- | ------------------------------------------------- |
| Body of a request, of an answer           | 1 MiB, 4 MiB                                      |
| First line and headers                    | 32 KiB, 100 headers                               |
| Requests an App works on at once          | 8, then 503                                       |
| One the App never says it is done with    | counts for 2 minutes                              |
| Connections of one sender, of all servers | 32, 96, then 503                                  |
| Bodies and answers of all, on Android     | a quarter of the memory it gives an app, then 503 |
| The App's answer                          | 25 s, then 504                                    |
| A connection on which nothing moves       | 15 s                                              |
| An answer that is taken too slowly        | 2 minutes in all                                  |
| Protocol                                  | HTTP/1.1                                          |

`hyper` reads the requests on the Mac, `llhttp` on iOS and a reader of its own
(`DeviceHttpHead.kt`) on Android; both are stricter. The Mac takes these, and
the phones answer 400:

- An address with raw UTF-8 bytes, which RFC 3986 does not allow. Browsers
  encode such an address. `curl` encodes only the path, so write `%E4%B8%AD` in
  a query, not `中`.
- Lines that end with a line feed alone. A small device has to send `\r\n`.
- A method that is not registered for HTTP, such as `FOO`.
- `Content-Length` twice with the same value. A browser that has the key in the
  address gets the redirect instead on Android, as on the Mac. On iOS it gets
  400 too.

Android gives an app little memory, often 256 MB, and ends one that needs more.
So the bodies on their way in and the answers on their way out, of all servers
together, have a quarter of it at most. Beyond that a sender gets 503, also for
an answer that the App has given. What has no body still goes on.

There is no limit on wrong keys: 128 random bits need none, and it would lock
out devices that share an address.

## When it listens

Without `background` the server listens while the App is on screen, and again
as the App comes back, on the same port if that is free. With it, it goes on
while Hatch runs, with the window closed too. A Mac that sleeps does not
answer, and Hatch does not keep it awake; it only asks the system not to slow
it down (App Nap) while a server listens.

An App with a `background` server is **held**: it is not ended for being off
screen or to make room for another App. At most 6 Apps are held (2 on
Android); the next
`start` with `background` fails with `too_many`.

After a change of network the server listens on the new addresses, and links
with the old address no longer lead there. The user is not asked again. An
`open` server off screen waits (`network-changed`) until they see the App
again: they allowed it in another network. That one may give the device the
same address: Hatch goes by what macOS tells networks apart by, the address
and the hardware address of the router. In a network without a router it knows
only of a change of address, or of a moment without any network.

| Event                                              | What happens                                                                                                |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| The App closes, crashes or reloads                 | The server ends; requests under way get 503. An App that opens again may start it                           |
| The App's engine stops (out of memory) or hangs    | The server ends with the next request, 10 seconds after its sender gave up (above)                          |
| The user presses "Stop server" in the list of Apps | It ends, and the App hears it                                                                               |
| Consent withdrawn                                  | It ends; the key is deleted. If the disk refuses, see below                                                 |
| Grant ended or narrowed, App archived or deleted   | Hatch reads the grant again on the instance's `apps.updated` event. The server ends, consent and key go too |
| Hatch quits                                        | It ends. With `background` it starts again with Hatch, see below                                            |
| Signed out, or another instance chosen             | It ends with every App session. Signing out deletes the key and the consent with the account's data         |

When Hatch cannot read the grant then (the instance fails or is busy), it asks
again until it can, first after 5 seconds and at most a minute apart. After two
minutes without an answer the server waits (`unconfirmed`): nobody is let in,
but consent, key and links stay until the grant is known to have ended. A
consent is checked also while the App is not open.

### Starting again with Hatch

An App that is held starts again with Hatch, without a window, for its server.
Hatch keeps which ones are, and with which access, in
`device-http-restarts.json` with the account's data. It writes that as a server
starts and as it ends, so a crash or a power cut changes nothing.

- **When.** Once the platform UI said hello, if its contract is minor 24 or
  later: only such a UI shows the server of an App it did not open, and can
  stop it ([platform-ui-host.md](platform-ui-host.md)). Also when the user
  comes back to an instance they left with a server on.
- **Which.** Those whose server was on. One that was stopped, closed with its
  App, lost in a crash of the App or taken back does not come back.
- **First the grant.** Hatch asks the instance what the App is granted now. If
  it has no server any more, nothing starts, and the consent and the key go. If
  the instance does not answer, as often at login, Hatch tries again after 5
  seconds, then less often, up to every 5 minutes. A change of network makes it
  try at once, and then after 5 seconds again. A package that this device
  refuses, or that needs a newer Hatch, is not tried again until Hatch
  restarts.
- **What it may do.** The App runs as one that is off screen. It cannot ask the
  user or open another App. It may start one server, in the background and with
  no more access than the one it had (`deviceServer.resume`). One that has not
  after 30 seconds ends, and does not start again. Nor does one start, or stay,
  whose consent, grant or server ended meanwhile, as long as nobody opened it.
- **`open`** waits (`network-changed`) until the user sees the App: Hatch does
  not know that it is still in the network they allowed it in.
- **Opening the App** shows the session that runs. The server goes on.
- **Not for an action.** An engine that runs an action of the App's menu bar
  item has no `device-http`: `resume` answers `null` there, and what is to
  start again stays as it is.

When the disk refuses to write that a server ended, Hatch empties the file: no
App starts again, rather than one that should not.

### When the disk refuses

When the disk refuses what ends a consent, the consent and the key are over
until Hatch restarts, and gone for good with the next write that works. On a
phone they stay over also when the session expires and the same user signs in
again. Until that write the App stays in "App permissions", which says that it
failed. The consent is not deleted before the key: each time Hatch writes the
consents it tries the key again, and while that fails the App stays in the list
and a new yes for its server does not count. Its server does not start again
with Hatch either way.

A question open as the grant ends goes away, and a yes to it is none, also when
the grant is back by then. The same goes for one open as the user takes back
what they allowed the App.

A device that was offline while a grant ended and was given again knows of
neither.

## On iOS

- **Which interfaces.** The app goes by what the kernel says of one: a running
  Ethernet or Wi-Fi interface that is no line between two points. The type
  that `Network.framework` gives can be wrong for a VPN's (in the Simulator it
  calls one Wi-Fi). The device's own hotspot gets no listener.
- **Only on screen.** iOS lets no app listen in the background, so
  `background` changes nothing, `inBackground` is always false and no `start`
  fails with `too_many`. The server pauses (`off-screen`) as the App leaves the
  screen, another App covers it or the device locks, and is back with the App.
- **The device stays awake** while an App's server listens: a device that
  locks itself answers nobody.
- **The grant is asked for**, as the app hears no events of the instance:
  every 50 seconds while an App has a server or its question is open, as an App
  opens and as the app comes to the front. An instance has 10 seconds of those
  to say what the grant is. So a revoke ends a server within a
  minute, and an instance that does not answer for two minutes pauses it
  (`unconfirmed`), on the Mac only after an event. It is asked at once when a
  network is back after a failure, and by a `start` for which the server would
  wait as `unconfirmed`.
- **An app that stood still**, as iOS suspends one that is not in front and a
  device sleeps, asks for the grant anew if that was longer than about 10
  seconds, and lets nobody in until the instance has answered. An answer it
  asked for before does not count. A request that comes meanwhile, or was on its
  way in, waits for 15 seconds at most; then its connection is closed without an
  answer.
- **The key goes before the question.** One that is left from an earlier
  consent is deleted before the user is asked again; if the disk refuses, they
  are not asked.
- **No "Stop server".** The app lists its servers to the platform UI like the
  Mac does, and those are always on screen. The App's own button, leaving it or
  "App permissions" ends one.
- iOS asks for no local network permission for connections it only takes, and
  has no firewall of its own.

## On Android

- **Which interfaces.** The app goes by the networks the system names: Wi-Fi and
  Ethernet, not a VPN over them, and not the device's own hotspot. A network
  that is back after a moment without one is another to Android, so an `open`
  server off screen waits (`network-changed`) then, also at home.
- **The system's own permission.** From Android 17 on an app may take
  connections from the local network only once the user allowed it ("nearby
  devices"). `start` asks for it after the user allowed the App, and fails with
  `system_denied` if they say no, with `not_in_front` if that question went away
  unanswered. The Android app of an instance on the local
  network has it already.
- **With `background`** the server goes on off screen, for at most 2 Apps, while
  Hatch's screen is among the recent apps: swiping it away ends the App and its
  server, and so does the system when it takes that screen away for memory. A
  service in the foreground (`connectedDevice`) keeps the process meanwhile.
  Its notification names the App and its address, never the link, and "Stop"
  ends every such server. The first time, Hatch asks for the notification
  permission; without it the server goes on, and only the list of Apps shows it.
  The screen of an alarm that is swiped away ends none.
- **A device that sleeps** takes a request as its Wi-Fi wakes it, which not
  every one does at once. After more than about 10 seconds asleep it asks for the
  grant first, and lets nobody in before the instance answered, nor passes on a
  request of someone who connected before it slept. Hatch keeps it
  awake while someone who was let in is connected; for anyone else until the
  grant is read, and 3 seconds more. Its log counts the connections that asked nothing.
- **A revoke may be missed** by a device that sleeps: it hears of one as it
  wakes or as a request comes. Granted again before that, the App keeps the
  consent and the key, and links given away before go on working. For a link
  that leaked, `renewLink` is the way.
- **Without `background`** the server pauses off screen, and the screen stays on
  while the App is before the user, as on iOS.
- **Nothing starts again** with Hatch or the device: `restarts` is always `null`.
- **The grant is asked for**, and **the key goes before the question**, as on
  iOS. An instance has 10 seconds to say what the grant is. It is asked at once
  when a network is back after a failure, and by a `start` for which the server
  would wait as `unconfirmed`.
- The app of one App has it where that App declared `device-http` as the app was
  made. Elsewhere its manifest has neither the service nor its permissions.

## Where it is not offered

- Under a platform UI older than contract minor 23, which can neither show
  which Apps have a server nor take the consent back
  ([platform-ui-host.md](platform-ui-host.md)).
- In the application of one App on a Mac, which has no way to that page yet.
  The iOS app and the Android app of one App have it.
- On Windows, whose firewall asks for an administrator: not built yet.
- In a widget, and in an engine without a window.

## Firewall

macOS needs no local network permission for a program that only takes
connections. Its firewall, when on, asks the user whether Hatch may accept
them; until they allow it others get no answer, and Hatch cannot tell.

HTTPS is not offered: a device on a home network has no name that a public
authority would certify. A page served this way is no secure context in a
browser, so it has no service worker, camera or clipboard.
