# Notification center

Apps and external Channels push notifications to the platform. Users route
them to destinations: signed-in iOS devices, webhooks, and Apps that accept
notifications. Everything is workspace-level, like Apps and dashboards; every
signed-in user can see and change it.

## Model

- **Source**: an App (kinds declared in its manifest), a Channel (kinds
  declared in platform configuration), the platform itself (test sends), or a
  user who sent straight to a group or destination (`user`, below).
- **Destination**: `device` (one mobile sign-in session), `webhook` (URL +
  signing secret), or `app` (an App whose live manifest declares
  `notifications.destination`). The App destination row is created on the
  deploy or rollback cutover that first declares it and is kept when the
  declaration is later dropped, so groups and routes survive; delivery then
  fails with "App no longer accepts notifications".
- **Group**: a set of destinations. A group with `autoAddDevices` gains every
  device destination created afterwards (a phone that turns on push, or signs
  in again and registers a new session). Turning it on does not add existing
  devices, re-registering an existing device never re-adds it after it was
  removed, and webhooks and Apps never join automatically. A full group
  (200 members) is skipped instead of failing the registration. An iOS app
  made for one App joins none ([below](#an-ios-app-made-for-one-app)).
  `UpdateGroup` takes the members to add and to remove
  (`add_destination_ids`, `remove_destination_ids`; `--add-destination`,
  `--remove-destination`), which the settings pages send, so people editing one
  group keep each other's changes. `destination_ids` still replaces the list.
- **Route**: `(sourceType app|channel|any, sourceId?, kind?) → group | destination`.
  Null source/kind match anything. All matching routes are expanded, then
  deduplicated per destination; each destination gets one delivery recording
  every route that selected it. An App never receives its own notifications.
  A device made for the source App gets one without any route.
  Platform and user notifications are never routed: they name their
  recipient, and their deliveries record no routes.
- **Reply form**: an optional form a notification asks people to answer
  (`buttons`, `single`, `multiple` and `text` fields). An edit may ask a
  new question by replacing or removing the form, which starts the next
  round (`replyRound`). Each round takes one answer, from whoever answers
  first, and the answer never changes.
- **Content**: a notification is text (`title` and `body`), Markdown
  (`markdown`) or a card (`card`, written in card markup or as a JSON tree),
  with a one-line `summary` for push banners and lists (optional for text,
  required otherwise). Markdown and cards compile into one render tree
  (`content`), and a card may put its questions inside it, which compile into
  the reply form. Formats, the summary, what each surface shows, the
  Markdown subset, the card markup and its component catalog are described in
  [notification-content.md](notification-content.md).
- **Response route**: `(sourceType, sourceId?, kind?) → target`, where the
  target is a webhook, an App that accepts responses, or the Agent. Every
  matching response route receives the answer once. An App may receive answers
  to its own notifications.

### Answers the Agent acts on

An answer reaches the Agent as a message in an Agent chat, queued like a
message a person sends (it starts a run when the chat is idle) and sent as the
person who answered (`src/server/notifications/agent-answers.ts`). The message
holds only what Hatch or a member wrote: who answered, the notification id,
round and source type, each answer by position in the form (`field 2: option
1`) or the typed text as a quoted string, and the routes' instructions.
Everything the sender chose, including field and option ids (any text can
spell out an instruction), stays out of the turn (for a Channel, anyone holding
its token is the sender). Only the chat whose Run sent the notification is
pointed at `hatch notification get`, since it wrote that content; a chat an
Agent route picked is told to act only as the route's instructions say, which
is where a member maps positions to actions.

- A notification the Agent sent with its Run credential keeps that chat
  (`notifications.agent_session_id`); answers go back there.
- A response route with an `agent` target sends answers to a fixed chat
  (`agent_session_id`; deleting that chat deletes the route, as deleting a
  destination does), or opens one chat per notification on its first
  answer, which later questions on the same notification reuse. Its optional
  `agent_instructions` follow the answer in the message.
- Creating or retargeting an Agent route needs a model to run the answers:
  the fixed chat's model or a configured AI provider, else `409`.
- An answer the Agent gave itself (a Run has no user) is never sent back.
- Each chat an answer goes to is an answer delivery of its own
  (`notification_response_deliveries` with `destination_type = agent`, the
  chat in `agent_session_id` or null for the notification's own chat, and
  the routes' `agent_instructions`). The dispatcher queues the message, so
  one chat that fails (a model since disabled) retries with backoff and shows
  in the delivery log without holding back the others; a removed chat or no
  configured model fails it. The message names the notification and the
  round, so retries never queue it twice.

Code: `src/server/notifications/` (`ingest.ts`, `dispatcher.ts`, `service.ts`,
`adapters/*`, `apns/*`). Tables: `notifications`, `notification_deliveries`,
`notification_destinations`, `notification_groups`,
`notification_group_members`, `notification_routes`, `notification_channels`,
`notification_responses`, `notification_response_routes`,
`notification_response_deliveries` (replies: `responses.ts`).

## Ingress

Both endpoints accept the same JSON body (≤64 KiB):

```json
{
  "kind": "order.shipped",
  "title": "Order 42 shipped",
  "body": "optional, ≤4000",
  "summary": "optional one line, ≤200; required with markdown or card",
  "url": "https://optional.example/absolute",
  "autoOpenUrl": "optional boolean; defaults to whether url is set",
  "priority": "optional integer -2..1; default 0",
  "data": { "optional": "JSON object ≤32 KiB" },
  "dedupeKey": "optional; repeats return the first notification",
  "occurredAt": "optional ISO-8601"
}
```

That is a text notification. A Markdown notification sends `markdown` (the
source, ≤16 KiB) and a card notification sends `card` (markup or a JSON tree)
instead of `title` and `body`, both with a `summary`; see
[notification-content.md](notification-content.md). `reply` (below) works
with every format.

`url` is any absolute URL a device can open: a web page, another app by its
own scheme (`mailto:`, `tel:`, `slack://…`), since leaving for another app is
intended, or a Hatch deep link: the page's path on the instance after
`hatch://`, such as `hatch://app/<slug>#/orders/42` or
`hatch://agent/<id>`, optionally `?instance=<origin>` for a page on another
instance. Phones open deep links natively; the web opens them on the instance.
Everything after the first `#` is the fragment, as in a web address, so
`hatch://app/<slug>##notes` opens the App with the fragment `#notes`.
Deep links to `/api`, `/cli` or `/login`, with dot segments, or with an
instance that is not a bare HTTPS origin are rejected with `400`, and so are
relative URLs and schemes that only run inside the current document
(`javascript:`, `data:`, `blob:`, `file:`, `about:`). Destinations
receive `url` as written.

`autoOpenUrl` makes tapping the notification on a phone open `url` instead of
the notification's page in the app. It defaults to `true` when `url` is set and
`false` otherwise; `false` keeps the notification page, and `true` without
`url` is rejected. Other destinations receive the flag in their envelope; the web UI shows
it on the notification detail.

`priority` follows Pushover's scale without emergency priority (`2`, repeat
until acknowledged, rejected with `400` like any other value outside
`-2..1`, a non-integer or a string):

| Priority | Name             | Phones                                                                      | Webhook and App destinations |
| -------- | ---------------- | --------------------------------------------------------------------------- | ---------------------------- |
| `-2`     | Lowest           | Not pushed; only in history (web, CLI, app)                                 | Delivered                    |
| `-1`     | Low              | Quiet: no sound, no banner, screen stays dark; lands in Notification Center | Delivered                    |
| `0`      | Normal (default) | Banner and sound                                                            | Delivered                    |
| `1`      | High             | Time-sensitive: also shown during Focus and Do Not Disturb                  | Delivered                    |

Every destination receives `priority` in its envelope and decides for itself
what it means there. See "Priority on the phone" below for the APNs details.
Priority never changes after the push.

Responses: `202 { id, deduplicated }`, `400` invalid body, `413` too large,
`422` undeclared kind.

- **App**: `POST /api/app/<id>/notifications`, HMAC with the App signing
  secret over `<timestamp>.<raw body>` (`x-hatch-timestamp`,
  `x-hatch-signature`), like KV. Requires a live, non-archived deployment
  with `notifications` and `backend`. The SDK `notify()` in
  `@hatch/app/notifications` uses the injected `HATCH_NOTIFICATIONS_URL`.
- **Channel**: `POST /api/notifications/channel/<channelId>` with the channel
  token in `x-hatch-secret` (header presence wins, even empty) or `?secret=`.
  Only the token's sha256 is stored; create and rotate return it once.
  Disabled channels answer 403.
- **User sends**: `SendNotification` (`hatch notification send`) takes the
  same body and exactly one recipient, authenticated by a user session, API
  key or Agent Run credential:
  - `channel_id` (`--channel`): as that Channel, without its token. It shares
    the kind check, dedupe scope and routing with token pushes
    (`ingestChannelPush`); `kind` is required. A disabled channel answers
    `CONFLICT`.
  - `group_id` (`--group`) or `destination_id` (`--destination`, any device,
    webhook or App destination): from the caller, never routed. The source is
    `user` with the caller's id and name (`notifications.user_id`, set null
    if the user is deleted; `source_name` keeps the name). A group reaches its
    enabled members, none queues nothing; a destination must be enabled
    (`CONFLICT`). `kind` is a free label, default `message` ("Message"), and
    dedupe keys are scoped to the sending user. Token pushes and Apps cannot
    address recipients this way: choosing them outside routes is reserved to
    users.

  An unset `auto_open_url` takes the same default as `autoOpenUrl`; the CLI
  sends `false` only for `--no-auto-open-url`. An unset `priority` is `0`;
  the CLI's `--priority` takes `lowest`, `low`, `normal`, `high` or the
  number (`--priority=-1` for negatives, since a bare `-1` reads as a flag). Unknown recipients answer
  `NOT_FOUND`, an invalid body or undeclared Channel kind `BAD_REQUEST`, and
  the response carries the queued delivery count so callers can spot sends
  that reached no enabled destination. `NotificationService` reads requests
  up to 128 KiB (twice the Channel push cap) because `data_json` is escaped
  inside the request.

### Edits and recalls

An App or Channel can edit or recall what it sent, under the same
authentication as pushing, and any workspace member can edit or recall any
notification:

- App: `POST /api/app/<id>/notifications/update` and `…/recall` (SDK
  `updateNotification(id, patch)` and `recallNotification(id)`).
- Channel: `POST /api/notifications/channel/<channelId>/update` and `…/recall`.
- Member (session, API key or Agent Run): `NotificationService.UpdateNotification` and
  `RecallNotification` (below).

```json
{
  "id": "<notification id>",
  "title": "…",
  "body": null,
  "url": null,
  "autoOpenUrl": false,
  "data": null,
  "silent": true
}
```

An edit changes any of `title`, `body`, `summary`, `markdown`, `card`,
`url`, `autoOpenUrl`, `data` and `reply`, and may switch the format; the
format rules are in [notification-content.md](notification-content.md#updating-a-notification).

An edit that changes the content or alerts again also sets `activityAt`, so
the notification moves to the end of the timeline. Answers and recalls leave
`activityAt` unchanged.
By default it also alerts phones again, replacing the notification with the
same id. Pass `silent: true` to only change content without another alert.
An update with only `id` repeats the alert with the current content.
Omitted fields keep their value and `null` clears `body`, `url` or `data`.
Without `autoOpenUrl`, a newly added `url` opens on tap (the push default), a
cleared one stops and a replaced one keeps the setting. `kind`, `priority`,
`dedupeKey` and `occurredAt` never change. Default edits use the original
priority: low stays quiet, normal alerts normally, high is time-sensitive,
and lowest stays off devices. A recall takes only `id`. The id is in the body
because the HMAC covers only the body: a replay can only repeat the same
change. Both respond `200 { id, revision, recalled, changed }`. `400` means an invalid
body or an empty silent edit. `404` means the notification does not exist or belongs
to another source (the two cases are indistinguishable). `409` means an edit
of a recalled notification. Repeating a recall, or a silent edit that changes
nothing, leaves the revision as it is, answers `changed: false` and sends
nothing. A default update always advances the revision, even if content is
unchanged. Retrying an update request can therefore request another alert;
delivery retries reuse the same revision.

Members edit and recall through `NotificationService.UpdateNotification` and
`RecallNotification` (CLI `hatch notification update|recall <id>`), the
counterparts of `SendNotification`, with the same rules. Notification ids are
globally unique, so the id alone names the notification. The platform has no
per-user permissions and members are all equal, so a member may change any
notification, whatever its source (App, Channel, platform or any user) and
whether or not its Channel is enabled. An App or Channel that edits it later
still can, and finds it recalled (`409`) if a member recalled it. In the RPC
an empty `body`, `url` or `data_json` clears the field.
RPC `silent: true` and CLI `--silent` preserve the content-only update behavior.
`hatch notification update <id>` repeats the alert; use `--silent` alongside
content flags to make a correction quietly.

Every edit and the recall increment `notifications.revision`, which starts at

1. Each delivery records `delivered_revision`, the revision its destination
   last received (`lifecycle.ts`, `dispatcher.ts`):

- In the same transaction, a change re-queues every delivery that already
  delivered something, as long as its destination is enabled and takes
  lifecycle events. Each such delivery gets a fresh attempt series.
- Deliveries that never delivered behave differently. A recall cancels them
  (`canceled`, shown as "Not sent"), so recalled content never goes out. After
  an edit, a pending delivery simply sends the newest content as the original
  notification.
- `planDelivery` picks the event from `delivered_revision`:
  `hatch.notification` when nothing was delivered yet, otherwise
  `hatch.notification.updated` or `hatch.notification.recalled`. Edits made
  before the dispatcher runs collapse into one event for the latest state.
- `alert_revision` records the most recent update requesting another alert
  (historical rows start at 0). A delivery alerts when that revision is newer
  than its `delivered_revision`. A subsequent silent correction cannot erase
  an outstanding alert, and a silent correction after a successful alert does
  not repeat it. A recall always suppresses outstanding alerts. Envelopes
  expose this per-delivery choice as `silent` (always true for recalls).
- `recordOutcome` share-locks the notification row before it writes. An
  attempt that sent an older revision than the current one goes back to
  `pending` instead of finishing, so a change that lands while a delivery is
  in flight is sent right after it. Events to one destination never overtake
  each other, because they share one delivery row and its lease.

Devices always take lifecycle events. Webhooks take them when "Also send edits
and recalls" is on (`lifecycle_events`, off by default, because a receiver
written for the original envelope would treat an edit as a new notification).
Apps take them when the live manifest sets
`notifications.destination.lifecycleEvents: true`; the deploy cutover copies
that setting onto the destination. History keeps the latest content plus
`editedAt` and `recalledAt`. The Web, mobile and CLI history mark notifications
as edited or recalled.

### Replies

A push may carry `reply`, a form people answer once:

```json
{
  "kind": "deploy",
  "title": "Deploy v2.4 to production?",
  "reply": {
    "fields": [
      {
        "id": "decision",
        "type": "buttons",
        "label": "Approve the deploy?",
        "options": [
          { "id": "approve", "label": "Approve" },
          { "id": "reject", "label": "Reject", "destructive": true }
        ]
      }
    ],
    "submitLabel": "Send"
  }
}
```

The form has 1-10 fields with unique ids. Every field has `id`, `type` and
`label` (optional on `buttons` fields), plus optional `description` and
`required` (default `true`).

| Type       | Answer         | Rules                                                                                                                                             |
| ---------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `buttons`  | one option id  | A single choice shown as buttons: 1-4 options, labels up to 32 characters; options may be `primary` (drawn filled) or `destructive`.              |
| `single`   | one option id  | 2-50 options, each with an optional `note` (≤40) and `badge` (≤16); `default` names the option chosen to begin with.                              |
| `multiple` | option id list | 2-50 options with `note` and `badge`, `minSelected` (default 1) to `maxSelected` (default all); `default` lists the options chosen to begin with. |
| `text`     | text           | `placeholder`, `multiline`, `maxLength` (default 1000, at most 4000).                                                                             |

When the last field is a required `buttons` field, its buttons replace the
submit button and submit the whole form. A card may instead write its
questions inside the card (`Choice`, `Buttons`, `Input`), which compile in
document order into this same form; such a request cannot also carry
`reply` (see [inline actions](notification-content.md#inline-actions)).

The rules live in `packages/hatch-platform-api/notification-reply*.ts`, shared
by ingress, the CLI and the mobile app. Empty values (`null`, `""`, `[]`, `0`)
mean "omitted"; settings that do not apply to a field type are rejected. The
stored form is normalized with every default filled in, and a `400` names the
field to fix (`reply.fields.0.options: …`). An edit with `reply` asks a new
question: a form replaces the current one and `null` removes it, either way
starting the next round (`replyRound` + 1, `respondedAt` cleared), which takes
its own answer; the same form again changes nothing. Recalling the
notification closes the form. Once the current round is answered, the
notification's `data` cannot change (`409`) unless the same edit asks a new
question, because answers are delivered with it and receivers use it to tell
what was answered; its other content may still be edited. Answers are stored
per round (`notification_responses` keyed by notification and round), each
`hatch.notification.responded` names its `response.round`, and receivers
identify an answer by `(notification.id, response.round)`. An answer to an
earlier round that is still being delivered goes out with that round's last
version (its content, `data` and form, from
`notification_revisions`), never with what a later question changed.

An answer names the round it was given on: the web and the phone app send
the round they show (`RespondToNotification.round`, `hatch notification
respond --round`, required there), and an answer from the push sends the
revision its notification showed (an app build without that answers only
the first question: after a new one its push answers are refused and the
person answers in the app). When an edit has asked a new question since, the answer is
refused (`409`, code `notifications.replyRoundChanged`; `QUESTION_CHANGED`
from the push), even when the new form keeps the old field and option ids.
Answers that no longer fit the current form are rejected (`400`).

Every edit that changes content or asks a new question keeps the replaced
version in `notification_revisions`: format, title, body, summary,
Markdown source and render tree, link and `autoOpenUrl`, `data`, form and
round. A recall keeps the notification's content too,
so nothing a notification ever showed is lost until it is deleted or passes
retention. List entries (`NotificationSummary`) count the kept versions
(`earlierVersions`).
`ListNotificationRevisions` (`hatch notification revisions <id>`) pages them
newest first with the answers to their rounds. On the web timeline, an edited
notification's "Edited N times · View history" and a recalled notification's
line open a side panel listing every version in full, newest first, with the
answer each question took and what changed from the version before; the
delivery log's detail page lists the same versions with their `data`. The
phone app opens them in a sheet from the same two places and from the detail
screen; `hatch://more/notification-history/<id>` opens that sheet directly. With a form,
`autoOpenUrl` defaults to `false`, so a phone tap opens the form.

Answers are keyed by field id: `{ "decision": "approve" }`. A `buttons` or
`single` field takes an option id, a `multiple` field a list of option ids, and
a `text` field the trimmed text. Unanswered optional fields are left out.
`respondToNotification` (`responses.ts`) runs in one transaction:

1. It locks the notification. An answer to a form an edit has since replaced
   or removed answers `409` (`notifications.replyRoundChanged`), a
   notification without a form `400`, a recalled one `409`, and a round
   already answered `409` with the existing answer (`ALREADY_RESPONDED`).
   Concurrent answers serialize on the row lock, and `notification_responses`
   has `(notification_id, round)` as primary key: a second answer to the same
   round is refused, while a later round takes its own.
2. It stores the answer with the user, a name snapshot, where it was given
   (`via`: `push`, `mobile`, `desktop`, `web`, `cli`) and, from a push, the
   device. It
   sets `responded_at` and increments the revision, recording the new value
   as `response_revision`.
3. It re-queues only device deliveries, so phones replace the notification
   with its answered state (see the phone section). Webhooks and Apps learn of
   the answer only through response routes: `planDelivery` does not count
   `response_revision` as a change they missed, so a webhook or App delivery
   that was in flight when the answer landed finishes without sending an
   edit event.
4. It queues one `notification_response_deliveries` row per destination that
   matching, enabled response routes select. Like routing, this applies to
   App and Channel notifications only: a member's direct notification (to a
   group or destination) keeps its answer in history.

Answers come from:

- The Web detail page (`respondToNotificationFn`, `via: web`).
- `NotificationService.RespondToNotification` for the mobile app, the
  platform UI and the CLI (`hatch notification respond`). The request names
  `via` (`mobile` for a phone or tablet, `desktop` for the desktop app, `web`
  for the platform UI in a browser, or `cli`, the default); it is history
  only and changes no permission.
- `POST /api/notifications/device-response`, a button or text reply on the
  notification itself. It is described in the phone section.

The dispatcher claims response deliveries from their own table with the same
lease, retry and backoff, and posts `hatch.notification.responded`. These
deliveries are one-shot: they never take revisions. An App destination
receives them only while its live manifest sets
`notifications.destination.responses: true`; the deploy cutover copies the
setting onto `accepts_responses`, and only such Apps (and webhooks) can be
response route targets. When an App later drops the setting, its deliveries
fail with "App no longer accepts responses." Every envelope's `notification`
carries `reply`. Only `hatch.notification.responded` carries `response`:
ordinary notification, edit and recall deliveries to a webhook or App never
include the answer, so a destination receives answers only when a response
route selects it.

```json
{
  "type": "hatch.notification.responded",
  "notification": {
    "id": "…",
    "reply": { "fields": ["…"], "submitLabel": "Submit" },
    "response": {
      "round": 1,
      "answers": { "decision": "approve" },
      "respondedBy": { "userId": "…", "name": "Ada" },
      "via": "push",
      "respondedAt": "2026-11-15T09:30:00.000Z"
    }
  }
}
```

`notification.data` passes through unchanged, so the sender can correlate the
answer with its own records. The envelope's top-level `revision` is the revision the answer
created (`response_revision`), on every attempt, even if the notification is
edited or recalled before the answer is delivered. `notification` itself shows
the current state of the answered round: an answer still being delivered when
an edit asks a new question goes out with its own round's last version
(its content, `data` and `reply`), never with the new round's. No other event carries that revision: notification, edit
and recall events use the content revision (`contentRevision`), which skips
the answer's, so `(notification.id, revision)` stays unique per event. The
dispatcher alternates which queue claims first, so a backlog of notification
deliveries never holds answers back. History retention keeps a notification while any delivery
of its answer is pending.

### Deleting notifications

Any workspace member can delete any notification from history, whatever sent
it: Web (row menu in the history list and Delete on the detail page), the
mobile app (touch and hold a row, or the trash button on the detail screen),
and `NotificationService.DeleteNotification` (`hatch notification delete <id>
--yes`), which accepts sessions, API keys and Agent Run credentials alike.
Apps and Channels cannot delete through their own credentials; they recall.

- Deleting removes the `notifications` row; its deliveries, its answer and
  any answer deliveries cascade. It is permanent and there is no tombstone.
- Nothing is sent. Copies that phones, webhooks and Apps already received
  stay where they are; recall first to remove it from phones. Deliveries
  that had not happened yet are dropped with their rows. An attempt that was
  already in flight may still reach its destination, and its outcome is not
  recorded (`recordOutcome` updates no row).
- The dedupe key is released, so a repeated push with it creates a new
  notification.
- An App or Channel that later edits or recalls the id gets `404`, like any
  unknown notification.
- `notification.deleted` (platform event) refreshes open Web history views and
  sends an open detail page back to the list. The phone that deletes also
  removes its own Notification Center copy; other phones keep theirs, and
  opening it shows "Notification not found".

## Delivery

Ingest writes the notification and its deliveries in one transaction and
wakes the in-process dispatcher (`ensureNotificationDispatcher`, started by
the Nitro startup plugin; it also polls every 5 s).

- Claims use `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)` with a
  2-minute lease, so concurrent workers never share an attempt and a crashed
  worker's rows become claimable when the lease expires. Outcomes are written
  only while the claimed attempt still owns the row.
- Up to 6 attempts with backoff 30 s, 2 min, 10 min, 1 h, 6 h. Network errors,
  timeouts, 5xx, 408 and 429 retry; other statuses fail. Failed deliveries can
  be retried manually (Web UI, `hatch notification retry`, `RetryDelivery`).
- Notifications are retained 90 days (deliveries cascade); rows with
  in-flight deliveries are never pruned. Members can also delete one earlier
  (above).

Webhook and App destinations receive the same envelope:

```json
{
  "type": "hatch.notification",
  "version": 1,
  "deliveryId": "…",
  "attempt": 1,
  "revision": 1,
  "notification": {
    "id": "…",
    "kind": "…",
    "kindName": "…",
    "format": "text",
    "title": "…",
    "body": null,
    "summary": null,
    "markdown": null,
    "content": null,
    "url": null,
    "autoOpenUrl": false,
    "priority": 0,
    "data": null,
    "dedupeKey": null,
    "occurredAt": "…",
    "revision": 1,
    "editedAt": null,
    "recalledAt": null,
    "createdAt": "…",
    "source": { "type": "app", "id": "…", "slug": "…", "name": "…" }
  }
}
```

`title` is always a string: the title of a text notification, the summary of
a Markdown or card notification. `body` is the body of a text notification
and the plain-text version of the others; `markdown` is the source of a
Markdown notification; `content` is the render tree of a Markdown or card
notification. See
[notification-content.md](notification-content.md#what-each-surface-shows).

`source.type` is `app`, `channel`, `platform` or `user`; `source.id` is the
App, Channel or sending user id (null for platform and deleted users) and
`slug` is set only for Apps.

`type` is `hatch.notification.updated` or `hatch.notification.recalled` for an
edit or a recall. Those envelopes carry the notification's current state.
`(notification.id, revision)` identifies one event.

Headers: `x-hatch-event` (the envelope `type`), `x-hatch-notification-id`, `x-hatch-delivery-id`,
`x-hatch-timestamp`, `x-hatch-signature` (`sha256=<hex HMAC(timestamp + "." + body)>`).

- **Webhook**: signed with the webhook's own secret (envelope-encrypted at
  rest because signing needs it; shown once on create/rotate). 10 s timeout,
  redirects are not followed, only the first 4 KiB of an error body is kept.
  Private and Tailscale addresses are allowed on purpose: the platform is
  self-hosted and URLs are configured by trusted workspace members.
- **App**: `POST /__notification` on the App backend via `callAppBackend`,
  signed with the App signing secret, 30 s timeout. A JSON `{ "result": string }`
  or `text/plain` response body is stored verbatim (≤2000 characters) as the
  delivery result; the platform never interprets it.
- **Device**: APNs, below.

## iOS push without a relay

Every self-hosted instance pushes directly to APNs over HTTP/2 with token
authentication (`apns/client.ts`, Node built-ins only), as Bark does. The
official app's credentials ship in `apns/shared-credentials.ts`: Apple
_topic-specific_ keys restricted to `app.hatch.mobile`, one per environment.
`HATCH_APNS_TEAM_ID`, `HATCH_APNS_TOPIC` and
`HATCH_APNS_{PRODUCTION,SANDBOX}_{KEY_ID,PRIVATE_KEY}` replace them as a whole
for instances that ship their own iOS build. Either way this is the instance's
_default_ credential. Settings shows which source is in use and what is wrong
with it. iOS apps with other bundle ids have keys of their own, stored in the
database ([below](#keys-for-other-ios-apps)).

What the shared key does and does not protect:

- The key can only push to the Hatch app (topic-specific), not other apps of
  the team.
- Pushing needs a device token. Tokens reach only the instances the device
  enabled push on (session-only `RegisterDevice`) and are never shown in UI,
  CLI or logs.
- Content sent by Hatch is end-to-end encrypted. At registration the device
  generates a 32-byte key per instance and sends it with its token over TLS;
  the instance stores it envelope-encrypted. Pushes carry only a placeholder
  alert plus `h: { v: 1, kid, c }` where `c` is AES-256-GCM in CryptoKit
  combined layout (nonce ‖ ciphertext ‖ tag) with AAD `hatch-push-v1|<kid>`,
  and set `mutable-content: 1` so the Notification Service Extension decrypts
  it. Apple sees no notification text from Hatch. Live Activity pushes are the
  exception: ActivityKit draws their content itself, so it travels in plaintext
  ([glance.md](glance.md#live-activities-on-ios)).
- The extension only authenticates pushes that invoke it. A push marked
  `mutable-content` that it cannot decrypt is shown as coming from an
  unverified source, without sender text. iOS runs the extension only when the
  sender sets `mutable-content: 1`, so this check is advisory, not a boundary.
- **Residual risk (accepted):** anyone who holds a device token can use the
  published key to show arbitrary alert text in the Hatch app on that device,
  by omitting `mutable-content`. Token holders are the instances where push
  was enabled, including an instance whose operator kept the token after the
  device signed out. Enable push only on instances you trust. Enforcing the
  encrypted format would require a trusted relay that holds the key; that is
  deliberately out of scope (no Expo push service, no hosted relay).

APNs responses: 410 / `BadDeviceToken` / `Unregistered` /
`DeviceTokenNotForTopic` fail the delivery and disable the device; credential
errors (403, `InvalidProviderToken`, …) fail without disabling and record the
error on the destination; 429 and 5xx retry. A text notification shows its
title and its summary, or its body when it has no summary. A Markdown or card
notification shows the source name as the title, its kind as the subtitle
(`ks: 1`; extension builds without it show "source · kind") and its summary
as the body. Bodies are shortened to keep the
payload within 4 KiB, then the URL is dropped, then the title is shortened;
the full text stays in the app's notification detail. When the URL opens on
tap (`ao: true` in the encrypted content), the title is shortened before the
URL is dropped, and dropping the URL always drops `ao`.

### Keys for other iOS apps

An iOS app built under another bundle id, such as a standalone build of one
App, is signed by the deployer's Apple account, and only a key of that team can
push to it. `apns_credentials` holds those keys (`apns/store.ts`): topic (the
bundle id), team, key id, the `.p8` key and the APNs environments it serves.
Members manage them in Settings → Notifications → iOS push keys or with
`hatch notification apns-credential list|add|replace|delete`.

**What the deployer needs.** In the Apple developer account: an App ID for the
bundle id with Push Notifications on, and an APNs key (`.p8`; Apple offers the
download once) that is team-wide or limited to that bundle id. A key may
serve one environment, Sandbox or Production, or both; tick what Apple shows
for it. TestFlight, ad hoc and App Store builds use production, builds run from
Xcode use sandbox. A team-wide key can be added for several bundle ids, once
for each.

**Which key signs a push.** `RegisterDevice` carries the app's bundle id as
`apns_topic`, without a push-type suffix, and it is stored on the device. An
app that sends none (every one up to 0.1.7) is taken for the default
credential's app, whichever that is now, so the column stays null. For the
device's topic and APNs environment, delivery takes the stored key, else the
default credential when it is for that topic. A stored key for the default's
own app therefore comes first, in its environments only; the list marks the
default as not used there, and deleting the stored key brings it back. Sending
the default's topic and sending none mean the same app, also when a device
changes from one to the other. Notifications go to the topic
itself, Live Activities to `<topic>.push-type.liveactivity`, signed with the
same key.

A bundle id belongs to one Apple team, so the topic alone decides and devices
do not send their team; the team is kept with the key because the provider
token names it. A topic has at most one key per environment (two partial
unique indexes), and a second team for a topic is refused.

**A device without a key** fails its own deliveries, naming the topic and
environment, and no others. It stays enabled. Settings and `hatch notification
destination list` mark it (`push_credential`: `no_credential`,
`no_environment_key`, or `misconfigured` when the `HATCH_APNS_*` settings it
relies on are invalid). In a Live Activity's `delivery.ios` it counts as
failed, and the server logs the reason.

**Replacing a key** changes the key and, when given, its team (after an app
transfer) or environments; the bundle id is fixed. An app with separate
production and sandbox keys needs both replaced after a transfer. **Deleting**
one keeps the app's devices with their routes and groups, because only the
phone could register them again. Their pushes fail until the app has a key, and
then work without the phone doing anything. Failed deliveries are not sent
again on their own (`hatch notification retry`). Either change clears the
credential error recorded on the devices concerned.

The private key is encrypted with the platform `SECRET` like the other stored
secrets, bound to its row, and no API, CLI output or log carries it. The
default credential is not copied into the table: it stays in the code or the
environment, and is listed read-only.

APNs ties a connection to the team and key of its first push, so the client
keeps one connection for each key. After any change of keys it takes them all
out of use and closes each once the pushes on it have finished, also those
still waiting for it to open.

### An iOS app made for one App

An iOS app can be built for a single App, with its own name, icon and bundle
id. It sends that App's id as `app_id` in `RegisterDevice`, stored in
`notification_destinations.only_app_id`. Such a device

- gets every notification of its App, without a route, while the destination is
  enabled, and that App's Live Activities;
- gets nothing else. The server checks this for each notification and Live
  Activity push when it is sent (`accepts` in `ingest.ts`, `liveDevice` in
  `glance/service.ts`), whatever a group or route says. The one exception is a
  test send, which names the device;
- joins no group, and groups, routes and direct sends that name it are refused
  (409). Settings and `hatch notification destination list` say why.

It can be switched off, renamed and removed like any other device. On a phone
that also has Hatch, a notification of that App that a route sends to Hatch
shows twice, once in each app, and so does each of its Live Activities.

**Changing.** A session that registers with another `app_id` than before, or
starts or stops sending one, gets a new destination with a new id. Groups,
routes, glance tokens and queued deliveries end with the old one, so nothing
chosen for one role reaches the other. The name and an off switch set in
settings carry over. A device that stops belonging to one App joins the
auto-add groups like a new one. The app must register its glance tokens again
whenever the returned id changes.

**Archiving** the App keeps the device, which gets nothing until the App is
restored, because an archived App can send nothing. **Deleting** the App
removes the device: `GetCurrentDevice` then returns none, and `RegisterDevice`
answers `NOT_FOUND`.

An instance that predates `app_id` ignores it and registers an ordinary
device. An app made for one App must therefore check
`destination.device.only_app` in the response, and unregister when it is
missing.

### Priority on the phone

The interruption level travels in the clear `aps`, next to the sound, so iOS
applies it even when the extension falls back to its own content, and app
builds that predate priorities (whose extension already copies the original
level onto the decrypted content) honor it too. Apple therefore sees each
push's priority, but never its text.

- `-2`: the device adapter sends nothing. The delivery succeeds with the
  result "Not pushed: lowest-priority notifications only appear in history",
  and so do the edits, recalls and answers of that notification, since the
  phone has nothing to replace. A reply form on it is answered in the app,
  on the web or with the CLI, never from a push.
- `-1`: no `sound`, `interruption-level: passive` (what Pushover's own app
  does for `-1`).
- `0`: `sound: default`, no level (active).
- `1`: `sound: default`, `interruption-level: time-sensitive`. The app holds
  `com.apple.developer.usernotifications.time-sensitive`, a capability that
  needs no Apple approval. iOS shows these during any Focus, Do Not Disturb
  included, unless the user turned time-sensitive notifications off for
  Hatch; they never override the ring/silent switch. That needs critical
  alerts (`com.apple.developer.usernotifications.critical-alerts`), which
  Apple grants only for health, safety and security apps and Hatch does not
  request. Builds without the capability show them as normal notifications.

All priorities use `apns-priority: 10`. The unverified fallback (a push the
extension cannot decrypt) never keeps the requested level.

Opening the URL on tap is gated on the extension. A push that bypasses it (no
`mutable-content`, see the residual risk above) can write any tap data, so the
extension signs the fields it decrypted, `HMAC-SHA256` over
`hatch-tap-v1|<len>|<origin>|<len>|<id>|<len>|<url>` with a key derived by
HKDF-SHA256 (`info = hatch-tap-v1`) from the device key. The app opens the URL
only when its native key module verifies that signature with this phone's key
for that instance; otherwise the tap opens the notification, which still shows
its link. A Hatch page (the instance's own web address or a `hatch://` deep
link) opens in the app, on the sending instance unless the link names another
one, which the app asks before switching to; a deep link never leaves the app.
Any other URL leaves the app through the same external-link policy as web
surfaces, so it needs no session on that instance.
Device rows reference their sign-in session with `ON DELETE CASCADE`, so
signing out or revoking the session removes the device. Better Auth deletes an
expired session only when it is presented again, which a replaced or wiped
phone never does, so the platform removes a device whose session has expired
itself: a delivery to it fails without contacting APNs and removes the device,
and an hourly sweep removes the ones nothing is delivered to. APNs is not
relied on for this; it may keep accepting pushes for a device that is simply
never online again instead of answering `Unregistered`.

The name a phone sends with `RegisterDevice` only names a new device row; the
app re-registers on every launch and token change without touching the name,
so a rename from the app, the Web UI or `hatch notification destination
rename` sticks. The app's default is the user-assigned device name when iOS
exposes it (that needs the managed
`com.apple.developer.device-information.user-assigned-device-name`
entitlement, which the app does not hold), otherwise the model name such as
"iPhone 17 Pro".

A device records why it is disabled (`disabled_reason`), which decides who may
turn it back on:

- `user`: disabled in settings. The app's automatic re-registration (launch,
  token rotation) keeps it disabled; only settings re-enable it.
- `device`: push turned off in the app (`UnregisterDevice`). The phone drops
  its key, so settings cannot re-enable it; turning push on in the app
  re-registers the same destination with its routes and groups intact.
- `unregistered`: APNs rejected the token. It revives when the phone registers
  a different token. The rejection only disables the device if it still holds
  the token that was rejected.

### Edits and recalls on the phone

An edit or recall push reuses the notification id as `apns-collapse-id`,
which iOS uses as the request identifier, so it replaces the notification
already shown. Default edits respect the original priority: normal and high
carry `sound: default`, high remains time-sensitive, low stays passive, and
lowest is not pushed to devices.
Silent edits and recalls have no `sound` and set `interruption-level: passive`.
The encrypted content carries `r` (revision), `e` (`u` for an edit, `r` for a
recall), and `a: true` for an edit that should alert again. A
recall's content is only "Notification recalled", without the original title,
body or link. Historical payloads without `a` remain silent. Existing app
builds that understand edits but predate `a` still suppress edit banners in
the foreground; rebuild the mobile app for the full behavior.

The extension tags its content with `hatchRevision`, `hatchEvent` and, for
alerting edits, `hatchAlert: true`. The app presents those edits with a banner
and sound even in the foreground. Device notification permissions, Focus and
sound settings still control the actual system presentation.

- **Builds without the filtering entitlement (default):** a recall leaves a
  silent "Notification recalled" placeholder. The app removes those
  placeholders when it opens, and removes the recalled notification directly
  when the recall arrives while the app is in the foreground. Only a silent
  edit appears in Notification Center without a banner.
- **Builds with the entitlement:** set `HATCH_NOTIFICATION_FILTERING=1`. The
  build then adds `com.apple.developer.usernotifications.filtering` to the
  extension and sets `HatchNotificationFiltering` in its Info.plist. Apple must
  approve that entitlement for the team, otherwise signing fails. In these
  builds the extension removes the recalled notification and suppresses the
  recall push itself. It suppresses a silent edit when the original is no
  longer shown, and suppresses any edit when the shown copy is already the
  same or a newer revision. An alerting edit may reappear after dismissal.

Rollout order: apply the generated `alert_revision` migration before starting
the updated server, rebuild the SDK packages, and rebuild/install the mobile
app for foreground banners and filtering behavior. The migration is additive
and gives existing rows 0, so an already pending historical edit stays quiet.
Rolling the server back leaves the extra column unused; a forward restart
uses each destination's delivered revision to resume pending changes.

### Replies on the phone

The encrypted content carries `q`, how the phone offers the form:

- `b`: the form is one required `buttons` field `f`, with options `a`.
- `t`: the form is one required `text` field `f`, with button title `l` and
  placeholder `p`.
- `f`: any other form; it is answered in the app.
- `x`: already answered; `s` says by whom and what.

The extension registers a category `hatch.reply.<notification id>` for every
`b`, `t` and `f` push before it shows the notification, because action titles
come from the decrypted content. It keeps the newest 64 such categories; ids
are time-ordered. The actions are:

- `b`: one action per option, with `authenticationRequired` (answers are
  final, so nobody answers from a locked phone) and `destructive` where set.
- `t`: a system text reply.
- `f`: "Answer…", which opens the app.

For `x` it adds the answer summary (`s`) to the body and sets no category.

Buttons and text replies are sent natively by `PushController`
(`clients/ios/App/Sources/Push.swift`), so they work when iOS wakes the app
only in the background, without the platform UI or the user's session. Two
signatures protect this path:

- The shared APNs key lets anyone who knows a device token send it a push
  that skips the extension. So the extension signs
  `(origin, notification id, field)` with a key derived from the device key
  (`hatch-reply-tap-v1`), and the app sends nothing without that
  signature and a matching category.
- The request carries `x-hatch-kid`, `x-hatch-timestamp` and
  `x-hatch-signature`: an HMAC with another derived key (`hatch-response-v1`)
  over `hatch-response-v1|<timestamp>|<body>`. The platform reads at most
  16 KiB of body and accepts it within five minutes from an enabled device
  whose sign-in session is still live (expired sessions linger until the
  hourly prune) and that received the notification. It records the answer as
  the device owner's (`via: push`).

When the request fails or someone answered first, the phone shows a local
notification saying so. "Answer…" opens the notification in the app. Once
answered, the next device delivery
replaces the shown notification passively, without its actions.

## Web UI

`/notifications` is the timeline: every notification as one stream ordered by
`activityAt` (`ListNotifications` with `order: "activity"`), oldest at the
top. It opens at the newest, follows new notifications while the reader stays
at the end, and loads older pages on scroll. A person's message shows as a
bubble, everything else as a timeline entry (its text, rendered Markdown or
card) with its reply form until someone answers; low-priority notifications
without a form share one collapsed row, and a recalled notification becomes
one line, named by its title or summary. When a source edits a notification
while the page is open, a marker stays where it was.

Each user has one read position in timeline order, shared by all their
devices (`notification_read_cursors`; the platform Agent has one of its own,
since Runs have no user). Everything after it is unread, except recalled
notifications and the reader's own sends; a notification its source moves past
the position by editing it is unread again. The position only moves forward.
The timeline marks read once the newest notification has been on screen in a
visible tab, keeps the divider and the "N unread · jump" prompt from when it
opened, and the menu bar bell shows a dot while anything is unread. Users who
existed when the position shipped start with everything read; a new user starts
from when they joined. `GetNotificationReadState` and `MarkNotificationsRead`
expose it (`hatch notification unread`, `hatch notification mark-read`).
Marking read names the newest notification on screen and the activity time it
was shown with (`activity_at`, `mark-read --at`); when an edit has moved it
since, the position stops at the version shown, so the edit and whatever
arrived in between stay unread on every device.

The phone app's Notifications screen is the same timeline (shared layout in
`packages/hatch-platform-api/notification-timeline.ts`): activity order, entries,
the unread divider and jump, and reading at the end moves the same read
position. Answering opens the notification's page, and the app icon's badge
shows the unread count.

`/notifications/log` is
the delivery log (filters, deliveries, answer deliveries), and
`/notifications/log/<id>` opens one notification there. The list names each
notification by its title (text) or summary (Markdown and cards); the detail
shows the rendered content, the summary and the Markdown source or canonical
card markup.

The NSH platform UI (the native apps, and the web UI by default)
has the same log as a page of its Notifications section, with the same filters,
last received first. Its detail also retries a failed delivery, of the
notification or of an answer (`RetryDelivery`, `hatch notification retry`).

## Management API

Web UI: Server Functions in `src/server/notifications.ts`. Native clients and
the CLI: `NotificationService` (`notification.proto`) at `/api/rpc`. Both call
`service.ts`. Session, API-key and Agent Run credentials may manage
everything, so the platform Agent uses `hatch notification ...` like a user.
A Run has no user, so its group and destination sends are recorded as source
`platform` named `Hatch Agent`; platform sends share one dedupe-key scope.
There is no Agent tool: new platform capabilities ship as CLI commands only.
`RegisterDevice`, `UnregisterDevice` and `GetCurrentDevice` act on the device
of the calling native login session, so they require a user session.
`ListApnsCredentials`, `CreateApnsCredential`, `ReplaceApnsCredential` and
`DeleteApnsCredential` manage the stored APNs keys; `GetApnsStatus` reports the
default credential only.
`RespondToNotification` answers as the calling user (a Run, which has no user,
answers as `Hatch Agent`), and response routes have their own CRUD
(`ListResponseRoutes`, `CreateResponseRoute`, …).

## Compatibility

`notifications` is an optional manifest field and capability, so no App
compatibility version or Runner protocol change is needed. Edits and recalls
are additive as well: `destination.lifecycleEvents` is optional. Deployed Apps
that do not set it never receive the new event types, which older SDKs'
`verifyNotificationRequest` would reject. The original envelope only gains
fields. Replies are additive in the same way: Apps receive
`hatch.notification.responded` only with `destination.responses`, webhooks
only through a response route someone creates, and phones without reply
support ignore `q`. Historical
deployments lack the field and neither push nor accept notifications. The
manifest schema is strict, so Platform and Runner must ship the same build.
The `user` source type is an additive envelope value: App destinations built
against the earlier `app | channel | platform` set receive it as a plain
string, so no compatibility version change is needed either.

The timeline additions are additive too. `notification.response.round` and
the content fields `format`, `summary`, `markdown` and `content` are new
envelope fields, which `verifyNotificationRequest` ignores (it checks only
`type`), and `notification.title` stays a string for every format. The #319
`card: { status, block }` input and the envelope's `notification.card` are
gone: send a card notification instead (see
[App compatibility](../skills/app-compatibility/SKILL.md)). A second
`hatch.notification.responded` for the same notification arrives only after an
edit asked a new question: the source itself with an SDK that has `reply` on
`updateNotification`, or a member through `hatch notification update --reply`.
Receivers that keyed answers by notification id should key them by
`(notification.id, response.round)`. Until then, a receiver that overwrites by
notification id shows the later answer as the latest one, but one that ignores
a notification id after its first answer drops every later round: update such
receivers before a source starts asking new questions. `activity_at`, read positions and revisions are platform
data and never reach Apps.
