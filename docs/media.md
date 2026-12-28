# Sound and video

A native App that holds the `media` capability plays sound and video
(`@hatch/app/native/media`), in one of two ways:

- **The player** belongs to the client. The App hands it a queue of its own
  files or of public addresses; the client loads them, plays them, shows them
  in the system's controls, and goes on while the App is off screen or its
  engine has ended.
- **Clips** ship with the App. NSH's own `Sound`, `AudioPlayer` and `Video`
  play them while the App runs, under the names `Sound`, `ClipPlayer` and
  `ClipVideo`.

| Piece                                                              | Where                                                                                              |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| App API                                                            | `sdk-internal/app/src/native-media.ts`; for App authors `skills/building-apps/references/media.md` |
| Addresses, redirects and the token, which every client's core runs | `clients/phone-core/fixtures/media/addresses.json`                                                      |
| `play`'s arguments, the queue, what ends playback                  | `clients/phone-core/fixtures/media/player.json`                                                         |
| Both in Swift                                                      | `MediaAddresses.swift` and `MediaPlayback.swift` (`HatchAppCore`)                                  |
| The iOS client's player                                            | `MediaCenter`, `MediaCalls`, `AVMediaDevice` and `MediaLoader` (`HatchShellCore`)                  |
| Its lock screen controls and `HatchMediaView`                      | `clients/ios/App/Sources/AppMedia.swift`                                                           |
| Both in Kotlin                                                     | `MediaAddresses.kt` and `MediaPlayback.kt` (`hatch-app-core`)                                      |
| The Android client's player                                        | `MediaCenter`, `MediaCalls`, `MediaFile` and `MediaPlaces` (`clients/android/shell-core`)          |
| Its sound, its controls and `HatchMediaView`                       | `ExoMediaDevice.kt`, `MediaService.kt` and `AppMedia.kt` (`clients/android/app`)                   |
| The rules in Rust, with the loader and the queue's owner           | `clients/desktop/crates/core/src/media/`, and `host/media.rs` for sessions and accounts            |
| Hatch for Mac's player, controls and `HatchMediaView`              | `clients/desktop/app/src/platform/macos_media.rs`                                                  |

The iOS and Android clients and Hatch for Mac offer it, also as the app of one
App ([standalone-ios.md](standalone-ios.md),
[standalone-android.md](standalone-android.md)). No other client does yet: for
them this page is the contract to build to. Recording (`capture`) is not part
of it so far.

**No iPhone or Android phone has shown it yet.** In the Simulator the queue
goes on with the app in the background and the device locked, and the lock
screen's controls work. That says nothing of an iPhone in the background: the
Simulator plays on there even for an app without the `audio` background mode.

`media` without `capture` is not sensitive: the platform's grant is enough,
and the device's user is not asked.

## Contract

Host calls `hatch.native.media.<method>`; answers are the usual envelope.

| Method                                        | Arguments                  | Answer               |
| --------------------------------------------- | -------------------------- | -------------------- |
| `play`                                        | `{ items, start?, rate? }` | `{ state }`          |
| `pause`, `resume`, `stop`, `next`, `previous` |                            | `{ state }`          |
| `seek`                                        | `{ seconds }`              | `{ state }`          |
| `setRate`                                     | `{ rate }`                 | `{ state }`          |
| `status`                                      |                            | `{ playback, last }` |

- An item is `{ id, path | url, title, kind?, artist?, album?, artwork?,
  seconds? }`: exactly one of `path` and `url`, `kind` `audio` (the default)
  or `video`. A queue has 1 to 100. `id` and `title` have 1 to 200 characters
  (Unicode code points), and an `id` is in the queue once. A member the client
  does not know is ignored.
- `start` is `{ id?, seconds? }`; `rate` is 0.5 to 2.
- A state is `{ status, itemId, index, seconds, duration, rate, error }`,
  with `status` `loading`, `playing`, `paused`, `ended` or `failed`;
  `duration` and `error` may be null. The state is null for an App that plays
  nothing, also while another one does: an App never learns what another
  plays.
- `last` is `{ itemId, seconds, at }`, where the App's last queue stopped, or
  null. The client keeps it until the App plays again, so an App that was
  closed can save the position when it opens.

`play` answers once the client has the queue, before any sound. It fails with
`invalid_argument` (also for an address below that is refused),
`unsupported_source` (HLS: the path of the address ends in `.m3u8`),
`not_in_front` or `too_many` (more than 30 in a minute). A command to an App
that plays nothing does nothing, and answers null.

Only the App on screen starts to play, or one the user just opened. A Desk
widget, a glance button's engine and a background task get `not_in_front`. A
Desk widget may `pause` and `resume` its own App's queue and read its
`status`; the engines with no window may read the `status`. Any other command
from them gets `not_in_front` too.

An App that is open runs its glance buttons and background tasks in its own
engine. What they start there follows the App's rule: `play` works while the
App is on screen, and gets `not_in_front` otherwise.

The client sends the event `hatch.native.media.changed` with `{ state }` to
the App's own engines, and to no other: at each change, and once a second
while it plays and the App is on screen. When another App takes its place,
the App gets one last state, `paused` with the error `replaced`, and then
null.

The native component `HatchMediaView` shows the picture of the App's video.
It is empty without the grant, and while another App plays.

### The queue

- An item that ends is followed by the next; after the last the state is
  `ended`. `resume` then begins with the first.
- `next` does nothing at the last item. `previous` goes to the item before
  within the first 3 seconds of one, else to its start. Both keep a pause.
- An item that fails leaves the queue there, as `failed`. `resume` tries it
  again from the same place, `next` and `previous` leave it.
- `seek` past the end goes to the end.

| `error`              | Why                                                          |
| -------------------- | ------------------------------------------------------------ |
| `network`            | No answer, also after one more try from the last byte it had |
| `unavailable`        | The server failed (5xx)                                      |
| `unauthorized`       | 401                                                          |
| `not_allowed`        | 403, or a redirect that is refused                           |
| `not_found`          | 404 or 410                                                   |
| `unsupported_source` | The device cannot play the file                              |
| `failed`             | Anything else                                                |
| `replaced`           | Another App plays                                            |

Artwork that cannot be loaded, or is larger than 2 MB or 50 megapixels, is left
out. A client shows it no larger than 1024 pixels.

The bytes of an item are of one file. A client keeps a strong `ETag`, or else
the `Last-Modified` (unless it equals `Date`), and the length from the first
answer, and sends the first two as `If-Range` with each later request. When an
answer names another file, the item fails with `failed` once what it had is
played, and `resume` begins with the new one. An answer may be shorter than the
range asked for: the client asks for the rest. The first answer has to say how
long the file is: an item whose answer does not (`bytes 0-1/*`) fails with
`unsupported_source`, on every client, since `AVPlayer` cannot play it. Later
answers may leave it out.

## Where the token goes

A `path` is a path of the App's own webhook,
`<instance>/api/app/<id>/hook<path>`, and is requested with the session's
Bearer token, as `webhook.auth: 'platform'` wants
([App webhooks](app-webhooks.md)). A `url`, or `artwork` with a whole
address, is public: `https:` only, and requested with no credential. The
token must reach nothing but this App's webhook, whatever the App or its
backend says. The same rules hold for `artwork`, and for the address a
recording will be uploaded to, which is always a path.

An address is refused before any request when its text holds

- anything but printable ASCII, or `"`, `<`, `>`, `\`, `^`, `` ` ``, `{`, `|`,
  `}` or `#` (`@hatch/app` encodes what is harmless, and leaves `%`, `?`, `#`,
  `/` and `\` as the App wrote them);
- a `%` that no two hexadecimal digits follow, or an encoded control
  character;
- in a `path`, before its `?`: no `/` at the start, an empty segment other
  than the last, or a segment that is `.` or `..`, has a `/` or `\` in it or
  is not UTF-8, as it is or after decoding it any number of times. Each time
  every escape is decoded, and a `%` that begins none stays as it is. A client
  may refuse a path that takes more than 16 times, as Android does: the time
  it takes would grow with the square of the length;
- in a `url`: an `@` before the path, or no host.

Then the client builds the URL, and checks the **finished URL** again: the
instance's scheme, host and port, and a path under the webhook's. It requests
the URL it checked, and does not build it a second time.

**Redirects.** The client follows them itself: an HTTP library would copy the
token to wherever the App's backend points, the platform's own API included.
A `Location` loses its fragment, is resolved, and then decided on its
finished URL:

- Under the App's webhook, clean by the rules above, and no hop before it
  left: with the token.
- Anywhere else, also on the same instance: over `https:` only, and without
  the token. Later hops of that chain have none either, wherever they lead.
- Refused: another scheme, an `@` before the path, no address, characters or
  escapes that an address may not have (the first two points above), and a
  sixth hop. The item fails with `not_allowed`.
- An upload follows no redirect.

The App proxy passes no `Location` on today, so such an answer would come
from something in front of the instance. The clients do not rely on that.

**A 401** fails the item. It does not end the session, and no client renews
one: the App's own backend may have answered it. The client asks for its one
shared check of the session, and only `AuthService/GetStatus` answering 401
with `unauthenticated` ends it
([Platform UI host](platform-ui-host.md)).

## When playback ends

A device has one player, whatever number of instances it is signed in to. A
queue, its `last` and its artwork belong to the App on one instance **and**
one account. `last` is kept in that account's directory, the queue and the
artwork in memory only. Each request takes the
token of the item's own instance, never that of the one on screen.

| Event                                                       | Playback                   | `last` and artwork |
| ----------------------------------------------------------- | -------------------------- | ------------------ |
| The App goes off screen, or its engine ends there           | Goes on                    | Stay               |
| The user closes the App                                     | Stops                      | Stay               |
| Another App plays, also the same one on another instance    | Stops, with `replaced`     | Stay               |
| Sign-out, or the session has ended                          | Stops                      | Go                 |
| The same on another instance, or for another account        | Goes on                    | Stay               |
| The grant is revoked, the App archived or deleted           | Stops before its next item | Go                 |
| The instance cannot be asked about the grant; a new version | Goes on                    | Stay               |

The webhook does not know of the `media` grant, so the client asks for the
App's grant before each new item. Only the instance's definite answer counts.
It asks once at a time for an App: an App that moves on before the answer gets
that answer for the item it is at. The sound and the artwork load after it.

An App's engine is not kept alive for its sound: one that starts anew reads
`status`. To close an App is its Close in the platform UI, which tells the
client (`apps.close` with `byUser`), also while the App is about to start
again, and also once it runs as a web App after a rollback. Nothing else is a
close: leaving its page, an engine that ends for the background minutes, for
another App or because it failed, and an App that starts again, by Reload or on
the page of a link.

An App whose engine has ended has no Close, and may still play. The user pauses
it in the system's controls, or opens the App again and closes it, or stops it
there.

## On iOS

- `AVPlayer` has no public way to send a header, so the asset has a URL of a
  scheme of our own, which names nothing, and `MediaLoader` answers for its
  bytes: it makes each request by the rules above and hands the bytes on as
  they come. A server that answers no `Range` plays from the start, and to
  seek is to load everything before that place again.
- What has loaded still plays after the connection is lost; the item fails
  once nothing is left.
- An `AVPlayer` that failed, or was there when the system's media services were
  reset, plays nothing again. The client takes a new one, and what played fails
  with `failed` at its place.
- The app has the `audio` background mode, takes the audio session
  (`.playback`) only while an App plays, and gives it back once
  nothing is left to play or resume. A call pauses; whether it goes on after is the system's word.
- The system's controls have play, pause and the position, next and previous
  for a queue, and 15 second skips for a single item. Pressing them brings
  Hatch to the front as it was, and opens no App.

## On Android

- ExoPlayer (Media3) plays, and reads every byte through `MediaFile`, which
  makes each request by the rules above. No other data source is registered:
  the player knows neither the address nor the token.
- An answer that brought bytes and then stands still for 10 seconds is asked for
  anew from the first missing one, where the server answers ranges, as on iOS:
  not every lost connection is noticed. Any other answer has 30 seconds.
- `MediaService` runs in the foreground (`mediaPlayback`) while an App plays,
  and for up to ten minutes after a pause. The system may end the process
  after that; the queue is gone then, and `last` has the place. No other app
  can start the service, and nothing plays by itself once the process ended.
- Some minutes after such a pause Android ends the service, and the queue stays
  in the controls while the process lives. The session leaves the service as
  it ends and goes to the next one: Media3 leaves its listener there, which
  would stop the next service. Without a service Hatch itself writes the next
  item into the notification, when the user goes on to it without playing.
- It starts with the App on screen. A play from the controls after a long pause
  takes the foreground first: Android 15 and later give the sound only to an app
  in front or with such a service. Where the system refuses it, the queue stays
  paused.
- The display stays on while a video plays and its picture is on screen, and at
  no other time.
- An App may have several `HatchMediaView`s, as one in each tab. The picture is
  in the one that came into view last; a hidden one has none.
- Close also ends the sound of an App that runs as a web App by then, after a
  rollback, as on iOS.
- The system's controls are those of a `MediaSession` over the queue: play,
  pause and the position, next and previous for a queue, 15 second skips for a
  single item. Pressing the notification opens Hatch as it was, and no App.
- Another app's short sound or a call pauses it, and it goes on after unless
  the user paused it meanwhile. Unplugged headphones, or another app that
  plays, pause it for good.
- The App's own clips count as another player where NSH asks the system for the
  sound: a `ClipPlayer`, or a `ClipVideo` that is not muted, pauses the queue
  for good, and a queue that starts pauses them. `Sound` plays over it.
- Hatch swiped away from the recent apps goes on playing, also while an item
  loads; a queue that is paused, ended or failed ends, and `last` keeps the
  place. Once Android ended the service nothing hears of the swipe, and the
  queue stays in the controls while the process lives.

## On macOS

- The player is of the process, on `AVPlayer`, and loads as on iOS. The
  application of one App is a process of its own with a player of its own: the
  "one player" above is one for each application, and two may play at once.
- It plays on with the window closed or minimized, over the list of instances
  and with another instance open. Quitting Hatch, an update included, stops it
  and keeps the place. While something loads or plays the app asks the system
  not to slow it down (App Nap). macOS itself stays awake while sound comes
  out, but not with the lid closed.
- The display stays on while a video plays, or loads to, and the user can see
  its picture. It may sleep for a paused video, for sound, and with the picture
  scrolled away or in a window that is closed, minimized or covered whole
  (looked at once a second).
- There is no audio session: nothing interrupts it, and other applications
  play along.
- Now Playing in Control Center, the keyboard's media keys and those of
  headphones have the same controls as on iOS. macOS gives them to one
  application at a time, the one that began to play last. They open no App.
- The App on screen is one whose view the user can see, so not in a window
  that is minimized or covered whole.

## Clips

NSH asks for its own `audio` permission for `Sound` and `AudioPlayer`. The
package of an App that declares `media` names it, and a client gives it to an
App that holds `media`.
The client gives neither `network` nor `mediaSession`, so they play files of
the package only. `media.supportsClips()` reads the grant alone, since a client without
the player (Windows) still plays clips. It is false in an engine with no
window, which gets no `audio`. `Video` of a file in the package
needs no permission.
