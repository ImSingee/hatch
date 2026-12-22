# Central server protocol

The central server is one small server that the owner of Hatch runs for every
client and instance of Hatch. It answers two questions:

- `/v1/announcements`: is there something every user must know?
- `/v1/updates/...`: is there a newer desktop app? ("Desktop updates")

It is not a Hatch instance, holds no user data and never sees an instance's
address or session.

| Part                                                           | State                                              |
| -------------------------------------------------------------- | -------------------------------------------------- |
| This protocol                                                  | version 1                                          |
| iOS and Android apps                                           | built (`docs/platform-ui-host.md`, contract 1.9)   |
| Announcements in the macOS and Windows apps                    | not built                                          |
| The server                                                     | not built; its domain is not chosen                |
| An instance's own polling and `/api/announcements` for the Web | not built; specified in "Instances and the Web UI" |

Until the domain is chosen, every client is compiled with an **empty server
URL**. Empty means off: the app sends no request, lists no `announcements`
capability and shows no UI for it. A build with a URL but no public key is off
too, since it could verify nothing.

## Announcements

Announcements are for very important matters only: a security problem, a
version that stops working. A user cannot dismiss one. It goes when it ends or
when the server withdraws it.

The server alone decides who gets which announcement, from the request's
parameters. A client shows what it is given.

### Request

```
GET <server>/v1/announcements?client=ios&version=0.1.0&build=4&channel=stable&os_version=18.2
If-None-Match: "<etag>"
Accept: application/json
Accept-Language: *
User-Agent: Hatch
```

`<server>` is the compiled URL: `https://`, without a trailing slash. Plain
`http://` is taken only on loopback, and only in development builds.

| Parameter    | Value                                              | Why it is sent                                                         |
| ------------ | -------------------------------------------------- | ---------------------------------------------------------------------- |
| `client`     | `ios`, `android`, `macos`, `windows` or `instance` | A matter may concern one client only.                                  |
| `version`    | the release version (`0.1.0`)                      | A matter mostly concerns a range of versions.                          |
| `build`      | the build number                                   | Tells apart builds that share a version. An instance sends its commit. |
| `channel`    | `stable` or `beta`                                 | A beta may have problems of its own.                                   |
| `os_version` | the system's version (`18.2`)                      | For the end of support of a system version. An instance sends none.    |
| `platform`   | `linux-x64`, `linux-arm64`, …                      | Only an instance sends it: its `client` does not name its system.      |
| `instance`   | 32 lowercase hexadecimal digits                    | Only an instance sends it, so the server can count instances (below).  |

A value is at most 64 characters of `A-Z a-z 0-9 . + - _`; a client replaces
any other character with `_`. The server ignores a parameter it does not know,
and answers a request that lacks one as well as it can.

An app sends nothing else: no device or user id, no address of an instance, no
language (the answer carries every language, so a user who changes the language
needs no new request). `User-Agent` and `Accept-Language` are fixed, because
the system would otherwise fill in the device's model and languages. The
server sees the sender's IP address, as every server does.

The request carries no cookie and no credential, follows no redirect (a 3xx is
a failure) and gives up 15 seconds after it was sent, whether or not the answer
is still coming in.

### Answer

| Status        | Meaning                                                                      |
| ------------- | ---------------------------------------------------------------------------- |
| `200`         | An envelope (below), with an `ETag`.                                         |
| `304`         | What the client keeps still stands. Only for a request with `If-None-Match`. |
| anything else | A failure: the client keeps what it has and tries again later.               |

With nothing to announce the server answers `200` with an empty list. A
withdrawal is therefore signed too: a `404` or an empty body withdraws nothing.

The body is one JSON object of at most 262,144 bytes. A client stops reading
past that.

```json
{
  "payload": "<base64 of the payload's bytes>",
  "signatures": [{ "key": "9f86d081884c7d65", "sig": "<base64, 64 bytes>" }]
}
```

`payload` and `sig` are standard base64 with padding. There are 1 to 8
signatures. The payload's bytes are UTF-8 JSON:

```json
{
  "v": 1,
  "client": "ios",
  "issued_at": 1797897600000,
  "expires_at": 1800489600000,
  "poll_after_s": 21600,
  "announcements": [
    {
      "id": "2026-12-security-1",
      "severity": "critical",
      "title": { "en": "Update Hatch now", "zh-CN": "请立即更新 Hatch" },
      "body": { "en": "Version 0.1.0 has **a problem**.", "zh-CN": "…" },
      "actions": [
        {
          "label": { "en": "Get the update", "zh-CN": "获取更新" },
          "url": "https://example.com/update"
        }
      ],
      "starts_at": 1797897600000,
      "ends_at": 1798502400000
    }
  ]
}
```

Times are milliseconds since the epoch; every number is written as 1 to 15
digits. A reader ignores a field it does not know, here, in the envelope and in
an announcement, so the server can add to version 1.

| Field           | Rule                                                                                                                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `v`             | `1`. A change that an old client would misread takes another number and another path (`/v2/`).                                                                                                                                       |
| `client`        | The `client` of the request. It keeps an answer for one client from being replayed to another.                                                                                                                                       |
| `issued_at`     | When the server made this payload. It never goes back for a client: see "Never older".                                                                                                                                               |
| `expires_at`    | Until when the payload may be shown at all, offline too: from then on a client shows none of its announcements, whatever their `ends_at`. The server signs again, with a new `ETag`, well before it; 30 days is a sensible lifetime. |
| `poll_after_s`  | How long to wait before the next request. A client holds it between 60 and 86,400 seconds.                                                                                                                                           |
| `announcements` | In the server's order. Of those that show now, a client puts the `critical` ones first, each severity in that order, and then shows the first 8.                                                                                     |

Of an announcement:

| Field                  | Rule                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                   | 1 to 100 characters of `A-Z a-z 0-9 . _ -`, once per payload.                                                                                                                                                                                                                                                                                                          |
| `severity`             | `important` or `critical`. A value a client does not know reads as `important`.                                                                                                                                                                                                                                                                                        |
| `title`, `body`        | Text by language, 1 to 16 of them, always with `en`. A language is a tag such as `en` or `zh-CN`: 2 to 8 letters, then parts of 1 to 8 letters and digits after a `-`. A title is one line (no control character, U+0000 to U+001F and U+007F to U+009F) of 1 to 400 bytes of UTF-8, a body Markdown of 1 to 16,384. One entry that breaks this breaks the whole text. |
| `actions`              | Optional: links the client only opens. A client shows the first 3 that follow the rules. A label is text like a title, of at most 120 bytes. A URL is `http://` or `https://`, printable ASCII, at most 2,048 bytes, without a user name (`https://a@b/`).                                                                                                             |
| `starts_at`, `ends_at` | It shows from `starts_at` until just before `ends_at`. Both are required: every announcement ends.                                                                                                                                                                                                                                                                     |

A client leaves out an announcement that breaks a rule, and an action that
breaks one, and shows the rest: one mistake never hides the others. (The payload
is signed, so this is the server's mistake or a newer format, not an attack.)
Without its `en` text, an announcement is left out.

Markdown is GitHub flavoured, without raw HTML; an image reads as a link. A
link in a body opens under the same rule as an action: `http` and `https`
only, any other shows as text or opens nothing.

### Signature

The signature is Ed25519 (RFC 8032) over these bytes:

```
"hatch.announcements.v1" 0x0A <the payload's bytes>
```

that is, the ASCII name of the document, one line feed, then exactly the bytes
the base64 decodes to. Nothing is canonicalized: a client verifies the bytes
it received and only then reads them. The name in front makes a signature
worthless for any other kind of document, even one signed with the same key.

A key's id is the first 8 bytes of the SHA-256 of its 32-byte public key, in
lowercase hexadecimal. A client is compiled with a list of public keys (base64)
and derives their ids, so an id is never configured. A signature is good when
its key is on the list and it verifies; one good signature is enough, whatever
the others are. Signatures by keys the client does not know are ignored.

**Rotation.** The server's private keys never leave the owner. To replace a key:

1. make the next key and ship its public key in every client beside the
   current one, long before it is needed;
2. sign with both, once clients that know only the old key are few but not
   gone;
3. sign with the new key alone once they are gone, and leave the old key out
   of the next release.

A client that knows none of the keys refuses the answer and shows nothing new;
updating it is the way out. **A stolen key** is dropped at once: sign with the
next key alone and release clients without the stolen one. A client verifies
what it keeps again at each launch, with the keys it has then, so what a
dropped key signed disappears with the update.

### Checks

In this order; the first that fails names the refusal:

| Reason          | Check                                                                                |
| --------------- | ------------------------------------------------------------------------------------ |
| `too_large`     | The body is at most 262,144 bytes.                                                   |
| `malformed`     | It is strict JSON (no duplicate key, no trailing comma) and an envelope as above.    |
| `unknown_key`   | At least one signature names a key the client has.                                   |
| `bad_signature` | At least one signature by such a key verifies.                                       |
| `invalid`       | The payload is strict JSON, `v` is 1, and its own fields follow the rules.           |
| `wrong_client`  | `client` is this client's.                                                           |
| `from_future`   | `issued_at` is at most 24 hours ahead of the device's clock.                         |
| `expired`       | `expires_at` is ahead of the device's clock.                                         |
| `older`         | `issued_at` is not before the newest one this client ever accepted from this server. |

A refused answer changes nothing: what was shown stays, and the client tries
again as after any failure.

`packages/hatch-platform-ui/announcement-vectors.json` holds envelopes signed
with a test key, the time and the keys to check them with, and what must come
out. Each refused one is right in every respect but one. Every client's tests
read it, the server's should too.
`packages/hatch-platform-ui/scripts/announcement-vectors.ts` writes the file.

**Never older.** A server behind a cache, or someone in between, could answer
with an old signed payload and bring a withdrawn announcement back or hide a
new one. A client therefore keeps the newest `issued_at` it accepted and
refuses anything before it. The server must not let `issued_at` go back; an
equal one is taken. The limit of 24 hours ahead keeps one mistaken payload
from locking clients out of every later one.

**Never kept for ever.** A `304` is not signed. Someone who can answer for the
server could keep a client on an old payload with it, but only until
`expires_at`.

### What a client keeps

One record for the whole app, not one per instance: the envelope's bytes, its
`ETag`, the address it was asked for (with its parameters), when, and the
newest `issued_at` accepted. It holds nothing secret. It is not in a directory
the system may empty.

- The client shows a kept payload offline and at launch, once it passed every
  check again.
- It uses a kept payload and its `ETag` only for the address they answered.
  After an update of the app or the system the parameters differ, and so might
  the server's choice ("update to 0.2.0" must not show in 0.2.0): the client
  shows nothing until it asked again. The newest `issued_at` stays.
- The record of another server counts for nothing.
- Without a payload that passes the checks it sends no `If-None-Match`, and a
  `304` is then a failure.
- An `ETag` is 1 to 256 characters of printable ASCII; any other is not kept.

### When a client asks

At launch and whenever it comes back to the foreground, if `poll_after_s` has
passed since the last answer (`200` or `304`), and while it stays in the
foreground each time it passes. A launch whose address differs from the kept
one asks at once, and so does a clock that went back. One request runs at a
time.

After a failure it waits 1 minute, then twice as long each time up to 6 hours,
or until the next launch, and then `poll_after_s` again once an answer came.
The user is never told of a failure.

The client follows the clock itself: an announcement shows and goes at its
`starts_at` and `ends_at` without a request.

### Notes for the server

- Its answer depends on the parameters only, so it can be cached by address.
  A cache must keep `ETag` and may hold an answer for a few minutes; clients
  ignore `Cache-Control`.
- The `ETag` changes with the bytes of the body.
- It can sign ahead of time: every combination of parameters that gets the same
  announcements for the same `client` can share one signed payload, so the
  signing key need not be on the machine that answers.
- `issued_at` keeps **one order for all payloads of one `client` value**,
  whatever their other parameters. A user who updates moves from one
  combination of parameters to another, and refuses the new one's payload as
  `older` if it was signed before the last one they accepted. So when the
  payload of one combination is signed again, sign those of every other
  combination of that `client` again too, with the same `issued_at` or a later
  one, and publish them together.
- It should keep what it logs of the parameters no longer than it needs to
  count versions.

## Instances and the Web UI

Not built yet; this is what the later task builds.

**An instance** asks as a client of its own, with `client=instance`,
`version`, `build` (the first 12 digits of the commit), `channel`, `platform`
and `instance`, and follows everything above. It verifies and keeps the
answer in its database. Its administrator cannot turn this off, which the
instance's documentation says together with what is sent.

`instance` is 16 random bytes in hexadecimal, made once per instance and kept
in its database. It is used for nothing else and derived from nothing: not the
address, a key or a user. The server can count instances and their versions
with it but learn nothing more, and it cannot be turned back into anything.

**The Web UI** never contacts the central server, so a user's browser shows
only that it uses its own instance. It asks the instance:

```
GET /api/announcements
```

A signed-in user gets `200` with what the instance would show now, in the form
hosts give the platform UI (`docs/platform-ui-host.md`, "Announcements"):

```json
{
  "announcements": [
    {
      "id": "2026-12-security-1",
      "severity": "critical",
      "title": { "en": "Update Hatch now" },
      "body": { "en": "…" },
      "actions": [{ "label": { "en": "Release notes" }, "url": "https://…" }]
    }
  ]
}
```

- Without a session it answers `401`: an announcement chosen by version tells
  what is wrong with this instance, which is not for a visitor to read.
- The instance leaves out what has not started, ended or expired. The answer
  has an `ETag` and `Cache-Control: private, no-cache`; the Web UI asks when it
  loads and every 15 minutes while it is visible.
- With nothing to show, or without a server URL, the list is empty.
- The native apps do not read it: they ask the server for announcements about
  themselves. An instance's own announcements show in its Web UI only.
- As for every capability a user can view, the task adds a public RPC and a
  `hatch` command for it.

## Desktop updates

The desktop app looks for a newer version of itself at two static files:

```
GET <server>/v1/updates/desktop/latest.json
GET <server>/v1/updates/desktop/latest.json.sig
```

The requests have no parameters and say nothing about the version, the system
or the user (`User-Agent: Hatch`, no cookie, no credential). One manifest serves
every platform. Neither address may redirect.

**The manifest** has the format of `nsh-updater` 0.10.1, and
`nsh update-manifest` writes it: `id`, `version` (semantic), `notes`, and
`platforms` by `<os>-<arch>` (`macos-aarch64`), each with a `url` (relative to
the manifest, or absolute with `https://`), `sha256`, `size` and perhaps
`deltas`. A manifest is at most 256 KiB, a signature 1 KiB, an archive 2 GiB.

**The signature** is the base64 of an Ed25519 signature over these bytes:

```
"nsh-updater-manifest" 0x00 <the manifest's bytes>
```

`nsh keygen` makes its key pair. The app is compiled with **one** public key,
not a list as for announcements: to change the key, publish an update signed
with the old one whose app has the new one.

**An archive** may redirect up to 5 times, to `https://` only. Its size and
SHA-256 must be the manifest's, wherever it came from.

**When it asks:** 10 seconds after the launch, then every 24 hours, an hour
after a failure, and when the user chooses it in the menu. Only then does the
user hear of a failure.

**To publish**, put the archives and patches in place first, then the manifest
and its signature.

How this and the announcements go together:

- The app is compiled with one server URL for both (`HATCH_CENTRAL_SERVER_URL`);
  an empty one turns both off. Updates also need their public key
  (`HATCH_UPDATE_PUBLIC_KEY`), and a build with only one of the two fails, so a
  release cannot lose its updates unnoticed.
- A manifest says that a version exists. That a user **must** update is an
  announcement.
- Manifests are signed with a key pair of their own, never with the
  announcements' keys: whoever can publish an announcement must not be able to
  publish an app.

## Failures

| What happens                                   | What the user sees                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| The build has no server URL                    | Nothing, and nothing is sent.                                                        |
| The device is offline, the server is down      | What was kept, until it ends or expires.                                             |
| The answer is refused for any reason           | What was kept. The app's log names the reason.                                       |
| The device's clock is wrong by more than a day | Perhaps nothing: TLS fails in that case too.                                         |
| The app is too old to know the server's key    | What was kept, until it expires.                                                     |
| The record cannot be written                   | The announcements, until the app stops. They are asked for again at the next launch. |
