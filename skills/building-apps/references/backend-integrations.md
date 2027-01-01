# Backend integrations

Read this reference for backend RPC, cron, webhook, long-running processes, or
starting App task runs from backend code.

## Deno Fetch/Connect backend

For a manifest declaring `backend.runtime: "deno-serve"`, the platform starts the
bundled backend with `deno serve` and owns its loopback listener. Default-export
a Fetch handler; do not call `listen()` or read `PORT`. The platform injects
`DATABASE_URL` only when the database capability is enabled and a deployment
has provisioned the database. Import generated code with an explicit `.ts`
extension.

```ts
import { createConnectRouter, type ConnectRouter } from '@connectrpc/connect';
import { compressionBrotli, compressionGzip } from '@connectrpc/connect-node';
import { createFetchHandler } from '@connectrpc/connect/protocol';
import { TodoService } from '../gen/service_pb.ts';

function routes(router: ConnectRouter) {
  router.service(TodoService, {
    async list() {
      return { todos: [] };
    },
  });
}

function createConnectFetchHandler(
  registerRoutes: (router: ConnectRouter) => void,
) {
  const router = createConnectRouter({
    acceptCompression: [compressionGzip, compressionBrotli],
  });
  registerRoutes(router);
  const handlers = new Map(
    router.handlers.map((handler) => [
      handler.requestPath,
      createFetchHandler(handler, { httpVersion: '1.1' }),
    ]),
  );
  return async (request: Request): Promise<Response> => {
    const handler = handlers.get(new URL(request.url).pathname);
    return handler?.(request) ?? new Response('Not found', { status: 404 });
  };
}

const handleRequest = createConnectFetchHandler(routes);
export default {
  fetch: handleRequest,
} satisfies Deno.ServeDefaultExport;
```

This Fetch bridge supports Hatch's Connect and gRPC-Web traffic, including
streaming responses. Native gRPC is not part of the App backend contract because
the Fetch `Response` API cannot represent HTTP trailers.

### Self-listening backend

For `backend.runtime: "deno-run"` or an omitted runtime, Hatch starts the backend
with `deno run` and injects `PORT`:

```ts
import http from 'node:http';
import { connectNodeAdapter } from '@connectrpc/connect-node';

const port = Number(Deno.env.get('PORT') ?? '8080');
http.createServer(connectNodeAdapter({ routes })).listen(port, '127.0.0.1');
```

To switch to Fetch, replace the self-listening adapter with the default export
above and select `backend.runtime: "deno-serve"` in the same source change.
Preserve `compatibilityVersion`. Register `compressionGzip` and
`compressionBrotli` as shown to retain compressed Connect and gRPC-Web traffic,
refresh the lockfile when dependencies change, validate, and redeploy. Upgrade
all serving platform processes before deploying Apps using the new mode;
older platform releases always invoke `deno run`.

Keep backend imports statically bundleable. Computed dynamic imports, separate
worker entries, npm native addons, and packages that expect unpackaged
source-relative resources are unsupported. FFI via `Deno.dlopen` can use an
explicitly authorized `backend.extraPermissions` flag such as
`--allow-ffi=backend/assets/library.so`; host commands/sidecars require scoped
`--allow-run` and a reviewed host executable or packaged asset. Relative paths
resolve from the artifact directory. These permissions must be strictly
necessary: use network, storage, KV, Data Tables, App tasks, or JS/Wasm
instead whenever possible. Before writing or deploying any such declaration,
explain the exact flags, necessity, and host-access risks and obtain explicit
user authorization; repeat this for every addition, broadening, or modification.
Apps and the platform share the same OS user, so these permissions can expose
platform credentials and other Apps' data.

## Invoking a deployed backend

Another App's backend reaches this one through `appAccess` and
`@hatch/app/apps`, not with these commands; see
[Reaching other Apps](app-access.md).

Use the current CLI profile or complete environment credentials to call a deployed
App method without local generated stubs:

```sh
hatch app invoke backend my-app app.v1.TodoService/ListTodos --json
hatch app invoke backend my-app app.v1.TodoService/CreateTodo --file request.json --json
```

Backend invocation uses the existing `/api/app/<id>/rpc/<Service>/<Method>`
Connect endpoint and unary JSON. The default request is `{}`; `--file <path|->`
reads valid JSON while preserving its original bytes and meaningful JSON values.
It accepts native Better Auth session credentials, user API keys or live Run JWTs.
Explicit keys take precedence over Bearer credentials, then Cookie; an invalid
explicit credential cannot fall back. Platform credentials are stripped before
App code and the platform signs exact raw request bytes with the App HMAC key.
Connect code, HTTP status and structured error details remain available in CLI
JSON failures with platform credentials redacted.

The CLI refuses streaming/non-JSON protocols and redirects and never retries;
a timeout or cancellation may follow an App mutation. Direct Connect/gRPC-Web
clients retain binary, compressed and streaming support through the runtime.
Use `hatch app invoke webhook` below for plain HTTP/raw-byte handlers.

## Cron

For new scheduled work prefer [tasks](tasks.md): a cron entry on a task gets an
input, step records, run history and its own instance. RPC cron jobs below
call the serving instance and fit a long-running backend that acts on its own
in-memory state.

Enable `cron` and `backend`, then declare a proto RPC method for each job. The
method must exist on the service named by `rpc.service`.

```json
{
  "capabilities": { "backend": true, "cron": true },
  "rpc": {
    "proto": "proto/service.proto",
    "service": "app.v1.MaintenanceService"
  },
  "cron": [
    { "name": "cleanup", "schedule": "0 3 * * *", "method": "RunCleanup" }
  ]
}
```

Scheduled methods are also reachable through the user RPC proxy, so authenticate
the cron call. The platform injects `HATCH_SIGNING_SECRET` and sends:

- `x-hatch-cron`: job name
- `x-hatch-timestamp`: Unix milliseconds
- `x-hatch-signature`: `sha256=<hex HMAC-SHA256(timestamp + "." + jobName)>`

Reject missing headers, timestamps outside a short replay window, and signatures
that do not match in constant time.

Regular platform-proxied RPC calls are also signed. Their HMAC payload is
`<timestamp>.<rawBodyBytes>`, so sensitive RPCs can verify that the caller passed
through the platform.

## Webhook

Enable both `webhook` and `backend`. Requests to the public
`/api/app/<id>/hook` endpoint and its subpaths are forwarded to
`/__webhook/...` as plain HTTP.

Select the platform auth mode in the top-level manifest block:

```json
{ "webhook": { "auth": "platform" } }
```

- `platform`: accepts the existing App webhook secret or native platform
  credentials (Better Auth Cookie/Bearer session, user API key in `x-api-key`,
  or live Run JWT in Bearer). The platform verifies them and signs the forwarded
  raw body with `HATCH_SIGNING_SECRET`; verify the HMAC over
  `<timestamp>.<exact raw body bytes>` (empty bytes for GET/HEAD). A signed body
  is limited to 1 MiB (413); for files see
  [Receiving an upload](#receiving-an-upload). A request
  another App relays through `appAccess` is signed over its method and path
  instead; use `verifyPlatformRequest` from `@hatch/app/apps`, which accepts
  both (see [Reaching other Apps](app-access.md)).
- `none`: no platform authentication and no platform signature. Invalid incoming
  Authorization/x-api-key values are ignored and stripped. The App must verify
  its own provider signature or dedicated private token; possession of a
  platform credential does not bypass that check.

Both modes strip Authorization and x-api-key, in all casing, as well as
Cookie, `x-hatch-*` and forwarding/hop-by-hop headers. `auth: none` does not mean
full header passthrough. Authorization and x-api-key cannot implement App-private
or third-party authentication. Use a dedicated nonreserved header such as
`X-App-Token` or a provider signature header, or a signature over the raw body.
Removed values are not copied to another header.

When other services call this webhook, describe its request contract in an
external doc (see External docs in the `building-apps` Skill). The webhook has
no proto, so unlike RPC methods it gets no generated reference; the doc is its
only description. Skip the doc when the webhook only serves the App itself, as
in the media case below.

## Receiving an upload

A photo, a recording or any other file over 1 MiB comes as a streamed upload:
the sender adds `x-hatch-body: streamed` to a request to a `platform` webhook,
and the platform passes the body on without holding it. Accept it with
`verifyUpload`, before the ordinary webhook check:

```ts
import { UploadTooLargeError, verifyUpload } from '@hatch/app/apps';

const photos = `${Deno.env.get('STORAGE_DIR')}/photos`;

async function receivePhoto(request: Request): Promise<Response> {
  const upload = await verifyUpload(request, { maxBytes: 20 * 1024 * 1024 });
  if (!upload) return new Response('Forbidden', { status: 403 });

  // Name the file yourself; never take a path from the request.
  const id = crypto.randomUUID();
  const partial = `${photos}/${id}.part`;
  await Deno.mkdir(photos, { recursive: true });
  try {
    const file = await Deno.open(partial, { write: true, createNew: true });
    await upload.body.pipeTo(file.writable);
    await Deno.rename(partial, `${photos}/${id}`);
  } catch (error) {
    await Deno.remove(partial).catch(() => {});
    if (error instanceof UploadTooLargeError) {
      return new Response('Too large', { status: 413 });
    }
    throw error;
  }
  return Response.json({ id });
}
```

- Read `upload.body`, never `request.body`: only the first keeps to `maxBytes`
  (200 MiB when you leave it out). Do not collect it with `arrayBuffer()`; write
  it to `STORAGE_DIR` as it comes.
- When the sender stops midway the stream fails. So write to a temporary name
  and rename it at the end, as above; then no half a file passes for a whole
  one.
- A backend that is stopped midway (a deploy, a restart) cannot remove its
  `.part` file. Before each upload delete those older than two hours: no upload
  takes that long, and a newer one may still be written, also by the instance
  being replaced. Doing it at startup alone would miss a file that is still
  new then.
- The signature covers method and path, **not the body or its headers**. The
  sender is an authenticated user of the platform, or the App named by
  `upload.appId` when `upload.via` is `'app'`. Check the content yourself before
  you rely on it, and do not trust `Content-Type`.
- `verifyPlatformRequest` refuses uploads and `verifyUpload` refuses ordinary
  webhooks. Give uploads a path of their own.
- The webhook needs `auth: "platform"`. With `none` nothing is signed and every
  body streams.

Try it from the CLI:

```sh
hatch app invoke webhook my-app --path photos --file photo.jpg --streamed \
  --timeout 600 --json
```

A native frontend sends such a request with `file.upload('/photos')`, with the
file as the body and its type as `Content-Type`; the name comes only if the App
puts it in the query (`/photos?name=…`). A web frontend does it with `fetch`:
the file itself as `body`, no `FormData`, and the header `x-hatch-body:
streamed`.

## Giving the user a file

`device.saveFile({ path: '/exports/beds.csv' })` in a native frontend saves the
answer of `GET /__webhook/exports/beds.csv` on the user's device:

```ts
import { verifyPlatformRequest } from '@hatch/app/apps';

async function exportBeds(request: Request): Promise<Response> {
  if (!(await verifyPlatformRequest(request)))
    return new Response('Forbidden', { status: 403 });
  return new Response(await bedsAsCsv(), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="beds.csv"; filename*=UTF-8''${encodeURIComponent('Gemüsebeete.csv')}`,
    },
  });
}
```

- The file is named by the call's `name`, else by `Content-Disposition`, else
  by the end of the path.
- Answer with the file itself. A redirect is refused.
- An answer outside 2xx reaches the App as an error with `status` and `body`.
- Stream a large file from `STORAGE_DIR`; nothing in between limits its size.

## Serving media from a webhook

A webhook response is streamed back to the caller, so the App can serve files
from `STORAGE_DIR` (video, audio, images, and downloads) on `/__webhook/...`.
The platform forwards `Range`, `If-Range`, `If-Match`, `If-None-Match`,
`If-Modified-Since`, and `If-Unmodified-Since`. It asks the backend for
`Accept-Encoding: identity` and does not compress or decompress the body.
Implement ranges on the raw file bytes.

- `200` with `Accept-Ranges: bytes` for the whole object.
- `206` with `Content-Type`, `Content-Range` with the file's size (never `*`),
  and `Content-Length` for a satisfiable range.
- `416` with `Content-Range: bytes */<size>` when the range cannot be
  satisfied.
- `304` with no body when `ETag` or `Last-Modified` matches.
- `HEAD` with the same headers `GET` would send and no body.

```ts
import { verifyPlatformRequest } from '@hatch/app/apps';

const episodes = `${Deno.env.get('STORAGE_DIR')}/episodes`;

// GET and HEAD /__webhook/episodes/<name>
async function serveEpisode(request: Request): Promise<Response> {
  if (!(await verifyPlatformRequest(request)))
    return new Response('Forbidden', { status: 403 });
  // Only a name the App gave; never a path from the request.
  const name = new URL(request.url).pathname.split('/').at(-1) ?? '';
  const file = /^[\w-]+\.m4a$/.test(name)
    ? await Deno.open(`${episodes}/${name}`).catch(() => null)
    : null;
  if (!file) return new Response('Not found', { status: 404 });

  const { size, mtime } = await file.stat();
  const etag = `"${size}-${mtime?.getTime()}"`;
  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Content-Type': 'audio/mp4',
    ETag: etag,
  });
  let [start, end, status] = [0, size - 1, 200];
  // A range of a version that is gone gets the whole new file.
  const current = (request.headers.get('If-Range') ?? etag) === etag;
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') ?? '');
  if (current && range && (range[1] || range[2])) {
    // `bytes=-500` is the last 500.
    start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
    if (start > end) {
      file.close();
      headers.set('Content-Range', `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    status = 206;
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  let left = end - start + 1;
  headers.set('Content-Length', String(left));
  if (request.method === 'HEAD') {
    file.close();
    return new Response(null, { status, headers });
  }
  await file.seek(start, Deno.SeekMode.Start);
  const part = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(chunk.subarray(0, left));
      left -= chunk.length;
      if (left <= 0) controller.terminate();
    },
  });
  // The file closes once it is read, or the caller goes away.
  return new Response(file.readable.pipeThrough(part), { status, headers });
}
```

Replace a file by renaming a new one onto it, never by writing into it: who
has the first half then gets the rest of the same file, or is told that it
changed.

`Content-Disposition`, `Cache-Control`, `ETag`, `Last-Modified`, `Expires`,
and `Vary` are forwarded. `Content-Encoding` is forwarded only when the App
itself sent an encoded body; do not gzip a byte range.
`X-Content-Type-Options: nosniff` is forwarded when that is the value.
`Set-Cookie`, CORS, CSP, HSTS,
COOP/COEP/CORP, and `Location` are not. An `auth: none` URL can be opened by a
browser or an external player such as VLC or IINA, because those clients send
`Range` without platform credentials. `auth: platform` still requires a
platform credential on every request, which those players do not send.

In platform mode credential selection is fail-closed: explicit `x-api-key`
wins over Authorization (Bearer session or Run JWT), with no Cookie/secret
fallback on failure. Otherwise `x-hatch-secret` wins over `?secret=` (even an
empty header wins). The `secret` query parameter is removed only when it actually
authenticated the request. With no explicit credential or secret, a valid Cookie
session requires trusted Origin or positive same-origin browser fetch metadata;
cross-site and missing-origin/missing-metadata Cookie calls are denied, including
GET. A page of the App may link its own webhook with `<a download>`; keep
`noreferrer` and a `no-referrer` policy off it, because Safari proves such a
download's origin only by its `Referer`. Native callers should use explicit credentials. No CORS access is added.

Invoke through the existing endpoint using the CLI's current profile or complete
environment credentials, without reading the App webhook secret:

```sh
hatch app invoke webhook my-app --path provider/events --file payload.bin \
  --content-type application/octet-stream --header 'X-App-Token: <app-token>'
hatch app invoke webhook my-app --file - --query 'delivery=one two' --json
```

Default: POST, empty raw body, `application/octet-stream`. `--file` streams exact
file/stdin bytes; add `--streamed` for a [streamed upload](#receiving-an-upload). GET/HEAD reject `--file`. `--path` accepts relative segments,
not URLs, percent escapes, traversal, query or fragments; repeat `--query name=value`
for safely encoded query parameters. Repeat `--header` for nonreserved headers;
platform credential/routing/signature headers cannot be overridden. The CLI sends
platform credentials to the runtime endpoint, where they are stripped before App
code. Non-JSON output is the exact response body (use shell redirection to save
binary output). `--json` returns `ok`, `status`, `contentType`,
`bodyEncoding: "base64"`, and the base64 `body`. Non-2xx exits nonzero. Calls are
never retried and redirects are refused; a timeout may have an unknown outcome.

For a handler that streams server-sent events, subscribe with `--sse --json`:

```sh
hatch app invoke webhook my-app --method GET --path prs/123/events --sse --json \
  --max-duration 600
```

It prints one NDJSON line per event (`{"type":"event","event","id","data"}`,
`data` as the raw string) between an `open` and an `end` record. `--timeout`
then bounds only the wait for headers; `--idle-timeout` (default 120s) fails
after that long without bytes, so have the handler send a `: ping` comment at
least every 30 seconds. On `stream_idle_timeout` or `stream_interrupted`, resume
with `--header 'Last-Event-ID: <details.lastEventId>'`; the CLI never
reconnects by itself.

Preserve exact raw bytes when verifying signatures; decoding and re-encoding a
binary or non-canonical body changes the HMAC input. For example, in `none` mode
verify a provider's `X-Provider-Signature` against `await request.arrayBuffer()`
or compare `X-App-Token` with your App-owned secret before processing. Keep these
checks in place when the caller also supplies a platform key.

In a `"deno-serve"` backend, route the webhook before the Connect handler:

```ts
const connect = createConnectFetchHandler(routes);

async function handleRequest(request: Request): Promise<Response> {
  if (new URL(request.url).pathname.startsWith('/__webhook')) {
    // Authenticate according to the selected mode, then handle the request.
    return new Response('ok');
  }
  return connect(request);
}

export default {
  fetch: handleRequest,
} satisfies Deno.ServeDefaultExport;
```

## Notifications

Enable `notifications` and `backend`, then declare the kinds the App pushes
and/or `destination` to let users route notifications to this App. Routes in
Settings → Notifications decide which notifications reach which devices,
webhooks or App destinations; the App never chooses recipients. You can inspect
and change them with `hatch notification ...` (for example `group list`,
`destination list`, `route create`) when the user asks.

```json
{
  "capabilities": { "backend": true, "notifications": true },
  "notifications": {
    "kinds": [
      { "kind": "order.shipped", "name": "Order shipped" },
      {
        "kind": "order.failed",
        "name": "Order failed",
        "description": "Payment or fulfilment failed"
      }
    ],
    "destination": {
      "description": "Forwards notifications to Slack",
      "lifecycleEvents": true,
      "responses": true
    }
  }
}
```

A kind is 1-64 lowercase letters, digits, `.`, `_` or `-`; names are shown to
users. Keep existing kinds stable: users' routes reference them, and pushing a
kind the live deployment no longer declares fails with 422.

### Pushing

```ts
import { notify } from '@hatch/app/notifications';

await notify({
  kind: 'order.shipped',
  title: `Order ${order.id} shipped`,
  body: 'Arrives Thursday',
  url: 'https://tracking.example.com/123',
  data: { orderId: order.id },
  dedupeKey: `shipped:${order.id}`,
});
```

`notify` POSTs to `HATCH_NOTIFICATIONS_URL`, signed with
`HATCH_SIGNING_SECRET`; both are injected only when the capability and backend
are enabled. That is a text notification: `title` (≤200 characters) and an
optional `body` (≤4000); see [Content formats](#content-formats) for Markdown
and cards. `url` must be
an absolute URL a device can open: a web page, another app by its own scheme
(`mailto:`, `tel:`, `slack://…`), or a Hatch deep link such as
`hatch://app/<slug>#/orders/42` (the instance web path after `hatch://`),
which phones open natively and the web opens on the instance (`javascript:`,
`data:`, `blob:`, `file:` and `about:` are rejected). Prefer a deep link for Hatch pages: the backend
does not need the instance origin. Tapping a notification with a `url` on a
phone opens that URL (a deep link opens the page in the Hatch app) instead of
the notification; pass `autoOpenUrl: false` when the link is only a reference
and the notification itself should open (`autoOpenUrl: true` without `url` is
rejected); `priority` is `-2`, `-1`, `0` (default) or `1` (see below);
`data` is a JSON object ≤32 KiB; the request body is capped at 64 KiB. A repeated `dedupeKey` returns the first notification with
`deduplicated: true`. Errors throw `NotificationError` with the HTTP status.
Pushing returns once the notification is stored; delivery happens afterwards
with retries, so never wait for or retry delivery yourself.

`priority` decides how phones present the notification; webhook and App
destinations receive every priority:

- `1` high: time-sensitive, shown even during Focus and Do Not Disturb. Use it
  only when someone should act now (a failed payment, an outage), not for
  routine updates.
- `0` normal: the default; omit the field.
- `-1` low: arrives quietly, with no sound and no banner.
- `-2` lowest: never pushed to phones; it is only listed in the notification
  history and still reaches webhook and App destinations. Do not combine it
  with a `reply` form someone must answer soon: nobody is alerted.

Any other value, including Pushover's emergency `2`, is rejected with 400.
Priority cannot be changed by `updateNotification`.

### Content formats

Give exactly one kind of content:

- **Text**: `title` and `body`, for short messages that read fine as a push
  banner. `summary` is optional; when set, phones show it instead of the
  body.
- **Markdown**: `markdown` (≤16 KiB), for structured prose such as release
  notes or a report. Images become links and raw HTML shows as text.
- **Card**: `card`, card markup (or a JSON tree) composed from the platform's
  components, for a state that changes (an order, a build, an incident) or a
  question asked inside the card.

Markdown and cards have no `title` or `body` and require `summary`: one line
of plain text, at most 200 characters, no line breaks. It is what phones show
as the push body (with the App's name as the title and the kind as the
subtitle), what lists and the delivery log call the notification, and the
`title` of envelopes; it never appears next to the content in the timeline.
Make it specific: `Order 42 shipped, arrives Thursday`, not `Update`.

Build card markup with the `card` template tag. It escapes every
interpolated value, so customer names, order notes or log lines can never
add or close an element or attribute. Never concatenate strings into markup.

```ts
import { card, notify } from '@hatch/app/notifications';

const { id } = await notify({
  kind: 'order.shipped',
  summary: `Order ${order.id} shipped, arrives ${order.eta}`,
  card: card`<Card icon="package" status="Shipped" tone="info">
  <Title>Order ${order.id} is on its way</Title>
  <Fields>
    <Field label="Customer">${order.customerName}</Field>
    <Field label="Arrives">${order.eta}</Field>
  </Fields>
  <Progress label="Route" value="3 / 5 stops" percent="60" tone="info" />
</Card>`,
  data: { orderId: order.id },
});
```

Interpolate only into text and quoted attribute values, never into a tag or
attribute name. Numbers and booleans are written as is, dates as ISO-8601 (for
`<time datetime>`), `null` and `undefined` as nothing (so `status="${null}"`
is left out), and an array of numbers as a comma-separated list (for
`<Trend values>`). To repeat elements, interpolate an array of
`cardFragment` results:
`` card`<Steps>${steps.map((step) => cardFragment`<Step state="${step.state}">${step.name}</Step>`)}</Steps>` ``
(inside a `<Card>`).

The `notification-content` Skill has the markup rules, the full component
catalog and an example for every design card; run
`hatch notification card check --file <path>` on a sample card while
developing (it runs offline). Invalid content throws `NotificationError`
(400) with the line and column, or naming `summary` when it is missing.

### Editing and recalling

Keep the `id` that `notify` returns when the App may later correct or
withdraw the notification:

```ts
import {
  notify,
  recallNotification,
  updateNotification,
} from '@hatch/app/notifications';

const { id } = await notify({ kind: 'order.shipped', title: 'Order shipped' });
await updateNotification(id, { title: 'Order delivered', body: null });
await recallNotification(id);
```

`updateNotification` changes any of `title`, `body`, `summary`, `markdown`,
`card`, `url`, `autoOpenUrl`, `data` and `reply`, and may switch the format.
Markdown and cards keep the current `summary` unless the update gives a new
one; pass a new one whenever the meaning changes (shipped becomes delivered).
Use one notification per thing the user follows (an order, a pull request)
and update the same card for each event about it, instead of pushing a new
notification: it moves to the end of the user's timeline, phones replace it
in place, and the earlier versions stay visible there:

```ts
await updateNotification(id, {
  summary: `Order ${order.id} delivered`,
  card: card`<Card icon="package" status="Delivered" tone="success">
  <Title>Order ${order.id} was delivered</Title>
</Card>`,
});
```

`reply` asks a new
question (for example "Merge?" after "Fix the failing check?"): a form replaces
the current one and `null` removes it, starting the next round, which takes its
own answer. Omitted fields keep their value; `null` clears `body`, `url` or
`data`. Phones replace the shown notification in place and alert again by
default, even if the content is unchanged. Pass `silent: true` to only change
content, or `{}` to repeat the alert with current content. Destinations that
take edits receive `hatch.notification.updated` with envelope `silent` telling
them whether to alert. `recallNotification` removes it from phones, and destinations that have
not received it yet never will. An App can only change notifications it pushed
itself (others answer 404). Editing a recalled notification throws
`NotificationError` with status 409. Repeating a recall changes nothing. Both
return `{ id, revision, recalled, changed }`.

### Asking for an answer

A notification can carry a `reply` form that people answer once: on the phone
(straight from the notification when the form is one required `buttons` or
`text` field), in the Hatch app, on the web or with the CLI. Whoever answers
first wins, and the answer cannot change.

```ts
const { id } = await notify({
  kind: 'deploy.approval',
  title: 'Deploy v2.4 to production?',
  data: { deployId: deploy.id },
  reply: {
    fields: [
      {
        id: 'decision',
        type: 'buttons',
        label: 'Approve the deploy?',
        options: [
          { id: 'approve', label: 'Approve' },
          { id: 'reject', label: 'Reject', destructive: true },
        ],
      },
    ],
  },
});
```

Field types: `buttons` (a single choice shown as buttons, 1-4 options, labels
≤32 characters; options may be `primary` or `destructive`), `single` and
`multiple` (2-50 options with optional `note` and `badge`, and a `default`;
`multiple` takes `minSelected`/`maxSelected`), and `text` (`placeholder`,
`multiline`, `maxLength` ≤4000). When the last field is a required `buttons`
field, its buttons submit the whole form. Use up to 10 fields with unique lowercase ids (letters,
digits, `_`); `required` defaults to `true`. An invalid form throws
`NotificationError` (400) naming the field, for example
`reply.fields.0.options: buttons fields need 1-4 options`. The form cannot be
edited later; recall the notification to close it. With a form, a phone tap
opens the form unless `autoOpenUrl: true`.

A card can ask inside itself instead: `<Buttons id="decision">` with
`<Button id="approve" primary>` children, `<Choice>` with `<Option>`s, and
`<Input>` compile in document order into the same form and arrive as the
same answers (keyed by those ids). Such a card cannot also pass `reply`.
In markup, `Choice` and `Input` are optional unless marked `required`;
`Buttons` always is. Updating the card with different inputs asks a new
question; removing them closes it.

The App does not pick where answers go. Users add response routes (Settings →
Notifications, or `hatch notification response-route create`) that send
answers to a webhook or to an App destination that declares
`"responses": true`. To receive answers to the App's own questions, declare
`destination.responses`, and tell users to add a response route to this App.
Put whatever the App needs to correlate the answer in `data`.

### Receiving as a destination

Declaring `destination` adds the App to the notification destinations users
can select. Routed notifications, and ones a user sends straight to the App,
arrive as `POST /__notification` with a JSON envelope that includes the source
(`type` `app`, `channel`, `platform` or `user`, with its id, slug and name), kind,
title, body, url, `autoOpenUrl`, `priority`, data, dedupe key and timestamps,
plus the content: `format` (`text`, `markdown` or `card`), `summary`,
`markdown` (the source, Markdown only) and `content` (the render tree, or
null for text). `title` is always a string (the summary for Markdown and
cards) and `body` the plain-text version, so a forwarder that only reads
`title` and `body` keeps working. The handler may do anything
with it (ignore it, forward it to another service, store it). Return 2xx when
handled; optionally return a free-form `result` string (≤2000 characters) that
users see in the notification history. Non-2xx, timeouts (30 s) and network
failures are retried with backoff up to 6 attempts; 4xx other than 408/429 fail
immediately. The same `deliveryId` can arrive more than once, so make handling
idempotent. An App never receives notifications it pushed itself, but response
routes may send it answers to its own questions.

With `"lifecycleEvents": true` on `destination`, the App is also told when a
source edits or recalls a notification it already received:
`type` is `hatch.notification.updated` or `hatch.notification.recalled`, and
`notification` carries the current state with `revision`, `editedAt` and
`recalledAt`. Several quick edits may arrive as one event. Handle events by
`(notification.id, revision)` and ignore a revision lower than one already
handled. Without the flag only `hatch.notification` arrives. Switch on
`envelope.type` whenever the flag is set.

With `"responses": true`, response routes may send the App
`hatch.notification.responded`. `notification.reply` is the form, with every
default filled in, and `notification.response` the answer:
`{ round, answers, respondedBy: { userId, name }, via, respondedAt }`. `answers`
is keyed by field id: an option id for `buttons` and `single`, a list of
option ids for `multiple`, the text for `text`. Unanswered optional fields
are absent. Each round of the form has exactly one answer, so handle it once
per `(notification.id, response.round)`; a round after 1 answers a question
the App asked later with `updateNotification(id, { reply })`.

Always verify the platform signature (HMAC over `<timestamp>.<raw body>`):

```ts
import {
  NotificationVerificationError,
  notificationResult,
  verifyNotificationRequest,
} from '@hatch/app/notifications';

if (new URL(request.url).pathname === '/__notification') {
  try {
    const { type, notification } = await verifyNotificationRequest(request);
    if (type === 'hatch.notification.responded') {
      const decision = notification.response?.answers.decision;
      await recordDecision(notification.data?.deployId, decision);
    } else if (type === 'hatch.notification.recalled') {
      await deleteSlackMessage(notification.id);
    } else {
      await upsertSlackMessage(notification);
    }
    return notificationResult(`forwarded to #ops`);
  } catch (error) {
    if (error instanceof NotificationVerificationError) {
      return new Response('unauthorized', { status: 401 });
    }
    throw error;
  }
}
```

In a `"deno-serve"` backend route `/__notification` before the Connect handler,
like `/__webhook`.

## Long-running mode

Set `backendMode: "long-running"` for in-memory state, WebSockets, or background
loops. Hatch starts it at deploy and restarts it after an exit.

The default `serverless` mode starts an instance on demand, reuses it while
requests keep arriving, and stops it once no request has been in flight for the
idle timeout (5 minutes by default). In-memory state, timers, and background
work do not survive that stop, so keep state in the database, KV, Data Table,
or storage. An idle stop sends `SIGTERM` and allows about 5 seconds before
`SIGKILL`. A request that arrives while an instance is shutting down is served
by a new instance right away, so two instances of one App can overlap briefly;
do not assume a single process owns a storage file.

## Deploys, rollbacks, and stops do not interrupt requests

A deploy, rollback, restart, or stop retires the running instance instead of
killing it. In both modes the retired instance receives no further requests,
finishes the ones it already holds, and then gets `SIGTERM` (about 5 seconds
before `SIGKILL`). Requests still open when the platform drain timeout
(5 minutes by default) elapses are ended the same way: `SIGTERM` first, so
shutdown code still runs. New requests go to an instance of the new
deployment right away. Archiving or deleting an App, and a forced stop, kill
every instance at once.

Design for that overlap:

- While a retired instance still holds a request, the old and the new
  deployment run side by side. Background loops, pollers, and queue consumers
  of a long-running backend can therefore run twice for that time; make them
  idempotent or guard them with a KV or database lease. Treat `SIGTERM` as the
  signal to stop background work and release such a lease.
- Old code keeps Data Table access only when the new deployment left the Data
  schema unchanged. After a schema migration its Data Table calls fail with
  409, so the request it was serving fails instead of writing through an
  outdated schema. A Data Table call made while a deployment is being
  activated waits briefly for it to finish.
- The App database (`DATABASE_URL`), KV, and storage are shared by both
  deployments with no such check. Keep changes to their layout compatible with
  the previous deployment, or migrate in two deploys.

Inspect and control the runtime with the CLI:

```sh
hatch app backend status my-app --json
hatch app backend restart my-app --json
hatch app backend stop my-app --json
```

`status` reports `state`, `keepAlive`, `lastError` (the most recent start
failure) and `drainingInstances`, the number of retired instances still
finishing requests. `stop --force` and `restart --force` kill instances
immediately and fail their in-flight requests; use them only when a drain must
not be waited for.

## Background runs from backend code

Start long or scheduled backend work as an App task instead of calling another
service: mark the RPC method runnable in the manifest and enqueue it from the
backend with `enqueueTask` from `@hatch/app/tasks`. Each run gets its own
backend instance, a recorded history and step records. See
[tasks.md](tasks.md).
