# Public platform Connect API

CLI parity adds complete safe list/detail views, normalized releases and four
App RPCs: `QueryAppKv`, `QueryAppDataTable`, `QueryAppDb`, and
`AssociateAppSession`. Resource `view` and deployment `normalized` use Protobuf
Value to preserve the allowlisted neutral JSON DTOs, including explicit null,
false, zero and empty values. Basic resource fields remain available to native
clients. The CLI validates and exposes the complete view rather than dropping
inspection metadata. See [the fifteen-tool matrix](cli-tool-parity.md).

Data calls have the same 256 MiB bounded message ceiling as build package uploads; ordinary
calls retain 16 KiB. Connect counts streamed/decompressed bytes. Query KV and
Data Table `input` Values use the authoritative shared strict domain validation
in `src/platform-api/data-schemas.ts`; outer request IDs and required messages
use Protovalidate. Actions, pagination and domain size bounds are unchanged.
Arbitrary JSON data is never model-normalized. Data failures hide values and
credentials; migration approvals expose only their fingerprint and guidance.
SQL receives Connect's cancellation signal before awaited lookups/preflight and
cancels database execution before connection cleanup, with no automatic retry.

Association derives only from verified Run context and is idempotent. Other
credentials report `not-applicable`, with no invented session. App create,
clone/update, deploy and rollback associate automatically.
App DB queries follow the current domain lifecycle: only already registered
databases are queried, under the lifecycle lock. Querying never provisions or
recreates a database.

CLI and native/mobile clients use the Connect API under `/api/rpc`.
The platform Web UI continues using TanStack Server Functions. User-deployed Apps
keep their existing, separate Connect services. Better Auth login, device grants,
polling and sign-out remain native HTTP endpoints under `/api/auth/*`.

The authoritative contract is
`packages/hatch-platform-api/proto/hatch/platform/v1/`.
`app.proto`, `auth.proto`, `agent.proto` and `sdk.proto` own their respective
services and request/response messages. `lifecycle.proto` holds App resource
and release messages; `file.proto` shares file payloads; `error.proto`
owns business error details. All files retain the `hatch.platform.v1` package.
The contract defines `hatch.platform.v1.AppService`, `AuthService` and
`SdkService`, plus session-only `AgentService`. The App lifecycle service
provides list, create, get, deployment (`CreateAppDeployment`,
`UploadAppDeploymentArtifact`, `GetAppDeployment`, `ListAppDeployments`,
`CancelAppDeployment` and the server-streaming `WatchAppDeploymentLogs`) and
rollback RPCs. Workflows and
their `WorkflowService` were removed; App tasks replace them. Auth provides `GetStatus` and session-only
`CreateHandoff`; Sdk provides `GetSdk`. `NotificationService` manages the
notification center for session, API-key and Agent Run callers alike; its
device RPCs are session-only (see
[notifications](notifications.md)).
There are no REST aliases or OpenAPI endpoint. Former `/api/v1/*`, including
`openapi.json`, and `/api/cli/v1/*` return JSON 404 rather than the SPA shell.

## Clients and code generation

Use the shared proto to generate clients for each language. TypeScript clients
use the committed descriptors in `packages/hatch-platform-api/gen/`:

```ts
import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import { AppService } from '../packages/hatch-platform-api/gen/hatch/platform/v1/app_pb';

const transport = createConnectTransport({
  baseUrl: 'https://hatch.example.com/api/rpc',
  useBinaryFormat: true,
  interceptors: [
    (next) => (request) => {
      request.header.set('x-api-key', '<user-api-key>');
      return next(request);
    },
  ],
});
const client = createClient(AppService, transport);
const { resources } = await client.listApps({});
```

RPC URLs follow `/api/rpc/hatch.platform.v1.<Service>/<Method>`. JSON and binary
Connect unary calls do not require HTTP/2. gRPC and gRPC-Web are not exposed by
this endpoint. Send `Connect-Protocol-Version: 1`. For example:

```sh
curl -X POST https://hatch.example.com/api/rpc/hatch.platform.v1.AppService/ListApps \
  -H 'Connect-Protocol-Version: 1' -H 'Content-Type: application/json' \
  -H 'x-api-key: <user-api-key>' --data '{}'
```

Run `pnpm platform-api:generate` after editing proto. Buf dependencies are locked
in `buf.lock`; generation maps Protovalidate descriptors to the existing npm
package instead of copying its generated sources. `pnpm platform-api:check`
checks Buf lint, proto formatting and generated-code consistency without editing
tracked files. CI runs this check. Future schema edits must preserve field
numbers and supported wire behavior; use Buf breaking checks against the
previous released contract and reserve removed field names/numbers.

## Validation and DTOs

Buf Protovalidate annotations are the public input validation source of truth.
The server applies `@connectrpc/validate` before invoking services. Rules cover
required strings, slug syntax/length, App name Unicode code-point length,
positive rollback versions, full deployment commit ids and allowed SDK kinds.
Protobuf decoding handles wire types. Unknown fields follow Protobuf evolution
rules. These rules do not reproduce the former Zod parsing or error messages.
Agent tool arguments keep their own Zod validation.

Lists return a `resources` array. Resource metadata contains only public identity,
status and ISO timestamps. Optional fields have explicit presence; omitted and
explicit `false` remain distinguishable. Files and the build package of
`UploadAppDeploymentArtifact` (`artifact`) are bytes, represented as base64
in Protobuf JSON. The CLI projects
messages into its existing JSON output and workspace format, including nullable
fields and base64 file contents.

IDs resolve exact immutable ID before slug. Domain services still enforce
resource existence, generation conflicts, Git cleanliness/fast-forward,
manifest compatibility, migration approvals, release locking and rollback
artifact/data fences. Deployment requests include the resource's observed
`createdAt` as `generation`, checked again under the deploy lock.

Source is not transferred through these RPCs. Clients push and fetch over Git
smart HTTP at `/api/git/app/<id-or-slug>.git`, authenticated by the
same credentials (HTTP Basic password, `Authorization: Bearer` or `X-API-Key`;
never a Cookie). Any branch can be pushed; `master` accepts fast-forward pushes
only and cannot be deleted. Tags cannot be pushed: the platform creates the
`deploy/*` tags at deploy time, and a push may only delete a tag outside
`deploy/*` (left over from before tag pushes were rejected). A deployment
names the `commit` to release, which must be on `master`, and defaults to its
tip; its build package (built by the platform's dedicated Builder, or by the
caller and uploaded) must be built for that deployment and commit. The removed
`DeployApp` RPC and its bundle upload have no drop-in replacement. The
workflow that replaces them is: push the commit over Git, call
`CreateAppDeployment` with `build: builder` and follow the Builder's build
(`WatchAppDeploymentLogs`), or with `build: local` build it yourself and
upload the package with `UploadAppDeploymentArtifact`. A Builder deployment
is refused with `BUILDER_UNAVAILABLE` on a platform without a Builder and
with `BUILDER_OFFLINE` while none is online; `GetServerInfo` reports both.
`ListDeploymentQueue` lists the unfinished deployments of every App. CLIs older than deployments cannot deploy and
must be upgraded. There is no RPC that downloads
source; read it with Git fetch, whose
master commit always matches the history it delivers. Rollback moves `master`
back to the restored release.

## Authentication and transport policy

Every valid Better Auth session (Cookie or Bearer session token), user API key
(`x-api-key`), or Agent Run JWT has full access to the existing lifecycle, auth
status and SDK procedures, and to `AgentService/ListSessions`,
`RenameSession` and `DeleteSession`. The other interactive Agent methods and
`CreateHandoff` require a Better Auth user session; API keys and Run JWTs
receive `permission_denied` with `SESSION_REQUIRED`, even alongside a valid
Cookie.
There are no added scopes or roles. A Run's context associates newly created Apps with
its conversation. `GetStatus` returns a credential oneof and safe user/key/Run
metadata, never secrets or raw account/session rows.

Explicit API key takes precedence over Authorization, then Cookie. Invalid,
empty or malformed explicit credentials cannot fall back to a valid Cookie.
Keys must be enabled, unexpired, unrevoked and have an existing owner. Run JWTs
must match live Run/session/Runner bindings, running/blocked status, lease and
expiry. They are not Better Auth account sessions or fleet credentials.
Internal fleet HTTP/WS remains separate.

Browser requests are accepted from the instance's own origins, the ones its
sign-in trusts: canonical `APP_URL` and the HTTPS origin of the currently
connected Tailscale node. Both come from the server's configuration, never from
the request's `Host` or forwarding headers. A request with any other `Origin` is
denied, whatever its credential, and so is a Cookie-only
`Sec-Fetch-Site: cross-site` request, also between the two own origins. No
permissive CORS headers/preflight are added. Interactive methods also deny
`Sec-Fetch-Site: cross-site` with an explicit token. Clients that are not
browsers send no `Origin` and are unaffected.
Ordinary request messages are capped at 16 KiB;
build package uploads at 256 MiB (the package itself at 200 MiB). In Protobuf
JSON the package is base64, a third larger, so a JSON client can upload
packages up to about 190 MiB; use the binary Protobuf encoding (as the CLI
does) for larger ones. Limits apply to actual received and decompressed
bytes, including chunked requests. Responses use `no-store`, `nosniff` and
`no-referrer`.

## Interactive Agent and App resources

These client-neutral resources extend the shared `hatch.platform.v1` contract.
There is no mobile service, duplicate App projection, REST alias, oRPC contract,
or OpenAPI document. Native clients reuse `AppService/ListApps` (`{resources}`)
and `GetApp` (`{resource}`), including their exact-ID-before-slug resolution.

All methods below are Connect unary POSTs beneath `/api/rpc/hatch.platform.v1.`
and require Cookie or session Bearer, except `ListSessions`, `RenameSession`
and `DeleteSession`, which accept every credential. Request fields are validated with Buf
Protovalidate and the ordinary 16 KiB limit. Protobuf unknown-field evolution
rules replace the retired strict JSON DTOs; only declared fields influence
behavior. Empty repeated/default scalar fields may be omitted in Protobuf JSON;
generated clients restore defaults. Optional fields retain presence rather than
REST `null`. Timestamps remain ISO strings.

| Service/method                 | Input                                                                                                                                                                | Output and reuse                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AgentService/GetModelCatalog` | Empty message                                                                                                                                                        | `{providers, defaultModel?}` containing enabled provider/model IDs, labels, reasoning flag and token/context limits. No provider keys or base URLs. Read-only, without provider-management side effects.                                                                                                                                                                                                                                                          |
| `AgentService/ListSessions`    | Optional `appId` (1–200 characters; the App's id or current slug, unknown is `not_found`), `limit` (0–100; 0 is every chat) and `cursor` (the previous `nextCursor`) | `{sessions, nextCursor?}` newest activity first (ties by id); each includes `id`, `title`, `appIds`, optional `providerId`/`modelId`, `messageCount`, `updatedAt` and `activity` (`working`, `needs_input`, `failed` when the latest run failed or was interrupted and none is active, or `idle`). Paging walks a keyset, so a chat with new activity moves to the top instead of shifting later pages. A cursor this server did not write is `invalid_argument`. |
| `AgentService/CreateSession`   | Optional `title` (≤200 characters), `providerId`/`modelId` (1–200 characters when present)                                                                           | `{id}`. Blank title becomes `New chat`; omitted models remain unset. Availability is checked when a run starts.                                                                                                                                                                                                                                                                                                                                                   |
| `AgentService/GetSession`      | `id` (1–200 characters)                                                                                                                                              | `{session}` with transcript `google.protobuf.Value` messages, optional `activeRun`, run timings, `updatedAt` Retry CAS and `serverTime`. One repeatable-read snapshot; pending questions/environment requests and `answeredAskId` preserve reconnect behavior. Missing session is `not_found`.                                                                                                                                                                    |
| `AgentService/RenameSession`   | `id` (1–200 characters), nonblank `title` (≤200 characters, trimmed)                                                                                                 | Empty message. Missing chat is `not_found`.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `AgentService/DeleteSession`   | `id` (1–200 characters)                                                                                                                                              | Empty message. Stops a working run, then removes the chat with its runs, attachments and Runner workspace. Missing chat is `not_found`; a Run deleting the chat it runs in is `aborted` (`CONFLICT`).                                                                                                                                                                                                                                                             |
| `AuthService/CreateHandoff`    | Empty message                                                                                                                                                        | `{url, ticket, expiresAt, completionUrl}`. Establishes the original session Cookie without resource configuration; fixed completion page, no caller-supplied URL/path, unknown JSON fields fail. See [browser handoffs](browser-handoffs.md).                                                                                                                                                                                                                     |

`AppService/CreateAppHandoff` and its request/response messages have been removed.
The old endpoint returns HTTP 404 (`not_found`), and outstanding legacy tickets
return HTTP 401 on consumption. Clients must migrate to the empty
`AuthService/CreateHandoff` request, wait for `completionUrl`, then navigate the
WebView themselves. See [migration and rollout impact](browser-handoffs.md#removed-app-handoff-contract-and-client-migration).

### Native authentication and one-use browser handoff

Login/device/logout retain Better Auth's existing HTTP contract. Native callers
use `/api/auth/device/code` and `/api/auth/device/token` with
`client_id: "hatch-mobile"` or, for the desktop app (macOS and Windows),
`"hatch-desktop"`; `/cli/authorize` labels the request **Hatch Mobile** or
**Hatch Desktop**
(`src/auth/device-clients.ts` lists the accepted clients). After approving a
`hatch-desktop` request the page opens `hatch://` to bring the app back to the
front; the link carries nothing, and the app still receives its session by
polling. A development build of the desktop host (`clients/desktop`) registers
`hatch-next-dev:` instead, so after approving its request the user returns to it
themselves, where polling has already finished the sign-in.
Open only the same-instance verification URL in the system browser, honor polling
intervals and pending/slow-down/denied/expired results, and keep the returned
session token in secure storage scoped to the exact instance origin.

The native auth transport is `POST /api/auth/handoffs/consume`: exactly one
URL-encoded `ticket` form field, maximum 1 KiB, no substitute Cookie/API
key/Bearer authorization. Successful consumption sets a signed, host-only
HttpOnly cookie for the **original session** and returns a 303 to the fixed
`/api/auth/handoffs/complete` page. That GET verifies the browser Cookie before
returning a script-free completion document. The client then navigates the same
WebView to its desired same-instance page. This form/redirect flow cannot be
represented by a unary RPC. Other methods receive 405; errors use HTTP JSON.

Validate the returned consume/completion URLs against the connected instance
before opening the WebView. The random ticket expires within 60 seconds or the
original session expiry, whichever is earlier. Only its SHA-256 identifier and
session/origin binding are stored in the existing verification table. Atomic
DELETE RETURNING prevents reuse. Consumption rechecks original session
revocation and the exact trusted origin, independently of resources. Resource
availability and authorization remain enforced by their actual endpoints.
Sign-out/revocation ends pending tickets and WebView sessions.

The published App RPC retains its App-specific checks and embed redirect as a
compatibility adapter over the same transport. There is no token URL, arbitrary
redirect, JavaScript credential bridge, new long-lived credential or permission
scope. Responses are no-store and no CORS permissions are added.

For client examples, legacy ticket compatibility and rolling-deployment order,
see [browser handoffs](browser-handoffs.md).

### Existing Agent run transport

The native client continues reusing the existing session-authenticated HTTP
transport. Explicit invalid Bearer never falls back to Cookie; API keys, Run
JWTs and cross-site requests cannot enter this interactive boundary.

| Method/path                                                      | Existing contract                                                                                                                                                      |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/agent/runs`                                           | Session/model IDs, composer text, optional images/attachments or revision-guarded Retry; returns run identity.                                                         |
| `GET /api/agent/runs/{runId}/events?after=N`                     | SSE `{seq,event}` and persistent replay.                                                                                                                               |
| `POST /api/agent/runs/{runId}/answer`                            | `{askId, answers}`, saved once; duplicates/concurrent submissions conflict. Snapshot `answeredAskId` covers pending Runner acknowledgement.                            |
| `POST /api/agent/runs/{runId}/cancel`                            | Existing cancellation behavior.                                                                                                                                        |
| `PUT /api/agent/sessions/{sessionId}/attachments/{attachmentId}` | Raw bytes, Content-Type and percent-encoded X-Attachment-Name; 25 MiB per-file limit, idempotent attachment ID, combined six-file and 25,000,000-byte run-body limits. |

### Migration and release order

Deploy this backend before the rebased native client. The unshipped generic-v1
interactive endpoints and `/api/mobile/v1` are removed without aliases. An old
client must upgrade; the new client never falls back to Server Functions or API
keys when `GetModelCatalog` is unavailable. Previously issued handoff tickets
expire within 60 seconds; request a fresh ticket after upgrading. There is no
schema/backfill or Platform/Runner/App/Workflow compatibility version change.
Rollback pairs backend and client revisions and leaves ordinary session
revocation available. Historical SDK58/generic-v1 native acceptance does not
verify this Connect migration; its checks are unit/contracts, type checks and
builds only.

### App icons and images

`AppService` adds `GetAppIcon`, `SetAppIcon` and `ClearAppIcon`;
`ImageService` has `ListImageModels` (offset `cursor`/`limit` paging like
`ListDashboards`), `CreateImageModel`, `UpdateImageModel`,
`DeleteImageModel` and `GenerateImages`, whose optional `image_model_id` picks
one of several image models (the first usable one when unset) and whose
response names the `image_model_id` used. `GetImageModel`, `SetImageModel`,
`ClearImageModel` and their messages, which managed a single instance-wide
selection, have been removed without aliases; the CLI ships with the platform.
`ModelService/ListModels` lists every provider model with its kind (paged like
`ListDashboards`) and `SetModelKind` moves one between `chat` and `image`, the
same change the Web model form's Category field makes. `UpdateModel` takes
`kind` too, for one change together with the model's other fields; an image
model takes no chat setting. All accept every
credential type. `SetAppIcon` takes either image bytes (its own 4 MiB message ceiling) or a candidate id. `Resource`
gains the optional `icon_path` for Apps with an icon. Image bytes are fetched
over plain authenticated HTTP, not RPC. See [App icons](app-icons.md).
`TOO_MANY_REQUESTS` (logical status 429) is a new public error code.

### App tasks

`AppService` adds `ListAppTasks`, `RunAppTask`, `ListAppTaskRuns`,
`GetAppTaskRun` and `CancelAppTaskRun`. All accept every credential type; a
run started with a Run JWT records the platform Agent as its actor.
`RunAppTask` takes the input as a `google.protobuf.Struct` and returns
`status: "failed"` instead of an error when the platform rejects the input,
so the rejection stays in the run history. A full queue (100 queued runs per
App) answers `TOO_MANY_REQUESTS`. `ListAppTaskRuns` pages newest first with
`limit` (1-200) and `next_cursor`. See [App tasks](../skills/building-apps/references/tasks.md)
and `hatch app task` in the [CLI README](../packages/hatch-cli/README.md).

`ListTaskRuns` pages the runs of every App the same way, with a status filter
and each run's App.

### App docs

`AppService` adds `ListAppDocs` and `GetAppDoc`, read-only views of the
Markdown docs an App's current deployment publishes for the services that call
it (declared in the manifest's `docs` list). `ListAppDocs` returns the doc
index, the deployment version and id, and the platform-relative webhook and
RPC endpoints, paged with an offset `cursor`/`limit` (every doc when unset).
`GetAppDoc` returns one body. Both accept every credential type. An archived
or never-deployed App answers `CONFLICT`; an unknown doc answers `NOT_FOUND`.
Rollback serves the docs of the restored deployment. See `hatch app docs` in
the [CLI README](../packages/hatch-cli/README.md).

### AI provider errors

`ProviderService` and `ModelService` answer what a form has to tell apart with
codes of their own: `PROVIDER_MODEL_EXISTS` (the provider has the model
already), `PROVIDER_HAS_IMAGE_MODELS` (the new API type cannot generate images)
and `PROVIDER_NEEDS_CHAT_MODEL` (`TestProvider` without an enabled chat model)
are `aborted`, logical HTTP 409. `ListRemoteModels` fails with
`PROVIDER_UNREACHABLE`, `PROVIDER_LIST_REFUSED` or `PROVIDER_LIST_UNUSABLE` (it
answered, though not with a model list, as at a wrong base URL), all
`invalid_argument`, 400. A `ProviderListRefused` detail beside
`PROVIDER_LIST_REFUSED` holds the HTTP status and the provider's own words,
without the key.

### Notification settings errors

`NotificationService` answers what a client cannot know beforehand with codes
of their own: `NOTIFICATION_DEVICE_PUSH_OFF` (`UpdateDestination` would enable
a device whose user turned push off in its app) and
`NOTIFICATION_AGENT_NO_MODEL` (`CreateResponseRoute`, or an
`UpdateResponseRoute` that changes the target, to the Agent without any AI
model) are `aborted`, logical HTTP 409. `APNS_KEY_INVALID` (the private key
is not an APNs `.p8` key) is `invalid_argument`, 400.

### Dashboard layouts

`SaveDashboardLayout` saves the widgets and all three layouts of a dashboard as
one change, like the web editor's Save, through the same domain service.
`expected_revision` is the `revision` of the `GetDashboard` answer the draft
started from; when the dashboard has moved on, nothing is saved and the call
fails with `DASHBOARD_CHANGED` (`aborted`, logical HTTP 409). At the expected
revision, widgets their Apps no longer offer fail the call with
`DASHBOARD_WIDGET_UNAVAILABLE` (`aborted`, logical HTTP 409). Its message and a
`DashboardWidgetsUnavailable` detail name all of them: the draft can be saved
without them. New widgets carry
an id of the client's choice and come back with a placement id. A placement
the request neither lists nor removes stays as it is, because it can be one
`GetDashboard` leaves out. Without `exact` the platform moves and resizes what
does not fit and returns the result, which is what an editor wants; with
`exact` it refuses, also when the request forgets a visible widget. The answer
is the whole dashboard, as `GetDashboard` returns it.

### Native App packages and the platform UI package

`AppService` adds `GetAppPackage`, a server-streaming method whose first
message describes the live deployment's signed `.nshpkg` (deployment,
version, build number, NSH app id, SHA-256, size, release key, bytecode) and
whose following messages carry its bytes in order, and `GetAppRuntimeTrust`,
which returns only public material: root public keys, release key
certificates and the signed revocation list. Both accept every credential
type. `GetAppPackage` answers `APP_NOT_DEPLOYED`, `APP_NOT_NATIVE` or
`APP_PACKAGE_UNAVAILABLE` (a native deployment released before packages were
signed; deploy again), all `failed_precondition` with logical status 409.
`GetAppRuntimeTrust` first finishes a release key revocation an earlier change
left pending; if that fails again, it returns the trust material as it stands
(the key shows revoked only if the new list was already written), so shells
can still open packages, and the next change or trust read retries what is left.

`ServerService` adds `GetPlatformUiPackage`, a server-streaming method shaped
like `GetAppPackage`: the first message describes the signed platform UI
package the instance serves to the native hosts (NSH app id, version, build
number, host contract, the instance build's commit, NSH release, SHA-256,
size, release key, bytecode), and the following messages carry its bytes,
unless `description_only` asks for the description alone. It accepts every
credential type, verifies against `GetAppRuntimeTrust` like an App package,
and answers `PLATFORM_UI_UNAVAILABLE` (`failed_precondition`, logical status 409) when the instance was built without the package or cannot read it. `PLATFORM_UI_CHANGED` (`aborted`, 409) is transient: another platform revision began serving a newer build while the request was signing its own (a rolling upgrade). Hosts' fetch, checks,
cache and fallback rules are in
[Platform UI and its host](platform-ui-host.md#the-instances-package).

`RotateAppReleaseKey` certifies a new release key under the instance's root
and signs every package with it from now on; live packages are signed with it
when next asked for, at the same build number. The key it replaces keeps
verifying the packages it signed unless `revoke_previous` revokes it in the
same change. `expected_active_key_id` makes the call a compare and swap: it
rotates only while that key is active and otherwise answers
`RELEASE_KEY_CHANGED` without rotating, so a failed call can be retried as is.
The response carries the new `key_id`, `previous_key_id`, `previous_revoked`,
`previous_revocation_pending` and the trust after the change.
`previous_revocation_pending` is true when the rotation took effect but
revoking the previous key failed: it stays pending, the next change or trust
read retries it, and the caller must not rotate again to retry.
`RevokeAppReleaseKey` revokes a release key that is not active: the root signs
the next revocation list with it added and its secret is deleted. Revoking a
key the list already names signs no new list, finishes what an interrupted
revocation left undone and returns `already_revoked: true`. Both return the
trust after the change and accept every credential type; the root key does
not rotate.

Their public error codes are `SIGNING_KEYS_UNINITIALIZED` (no native
deployment has created the keys yet), `RELEASE_KEY_CHANGED`
(`expected_active_key_id` is no longer active) and `RELEASE_KEY_ACTIVE`
(revoking the active key: rotate first), all `failed_precondition` with
logical status 409, and `RELEASE_KEY_NOT_FOUND` (`not_found`, 404) for a key
the instance never had. See [Signed packages](app-native-runtime.md#signed-packages),
`hatch app package`, `hatch app runtime-trust` and `hatch app release-key` in
the [CLI README](../packages/hatch-cli/README.md).

### Native capability grants

`AppService` adds `ListNativeGrants`, `GrantNativeCapability` and
`RevokeNativeCapability`. A native App declares the native capabilities it
uses in `app.native` (ids from the catalog in
`packages/hatch-manifest/src/native-capabilities.ts`, some with static
params); a grant lets native shells give the App that capability. All three
return the App's `AppNativeGrants`: the catalog version, whether the live
deployment has a native frontend, and each capability the live deployment
declares (in declaration order) or a grant names, with its `state`
(`granted`, `ungranted`, `lapsed` for a grant whose param values the live
deployment declares none of (a capability whose lesser access has no values,
`device-http`, stays `granted` without them), or `undeclared` for a grant kept from a
deployment that declared it; neither of the last two is in effect), declared params, `sensitive`, and the grant
(params, params in effect, time, `granted_by`: a user id or `agent`).

`GrantNativeCapability` grants a capability the live deployment declares,
with `params` within the declared ones; unset `params` grants every declared
value and an empty `params` grants none. Granting again replaces the grant.
`RevokeNativeCapability` deletes the grant and changes nothing without one.
Every credential type may call them; a grant an Agent Run makes is recorded
as `agent`. Grants are deleted with the App and never changed by deploys: a
deployment that stops declaring a capability leaves its grant out of effect,
and a rollback that declares it again restores it.

Errors: `NATIVE_CAPABILITY_UNKNOWN` (`invalid_argument`, 400) for an id the
catalog does not have, `NATIVE_CAPABILITY_PARAMS_NOT_DECLARED`
(`invalid_argument`, 400) for params beyond the declared ones or outside the
catalog, `NATIVE_CAPABILITY_NOT_DECLARED` (`failed_precondition`, 409) when
the live deployment does not declare the capability, and `APP_NOT_DEPLOYED` or
`APP_NOT_NATIVE` without a live native frontend.

Shells read the grants in effect when they start the App: `GetApp`'s
`frontend.nativeGrants` lists `{ capability, params }` for every capability
the live deployment declares and the App holds, with the params in effect.
See [Native capabilities](app-native-runtime.md#native-capabilities) and
`hatch app native` in the [CLI README](../packages/hatch-cli/README.md).

### App actions

`AppService/ListAppActions` lists what Apps offer in Siri, Shortcuts and
behind the Hatch icon (`app.actions` in the manifest): of every App whose live
deployment declares actions, whose `actions` native capability is in effect
and which is not archived, or of the one App `id` names by id or slug. Apps
come in id order, in pages of `limit` (default 50, at most 100) with
`next_cursor`; actions and inputs come in the App's own order. Every
credential type may call it, and it only reads: a deploy or rollback changes
the actions. An App that offers none has no entry; an unknown `id` answers
`NOT_FOUND`. See [App actions](app-actions.md) and `hatch app actions` in the
[CLI README](../packages/hatch-cli/README.md).

### App home-screen page

`AppService` adds `GetAppShortcut`, `EnableAppShortcut`, `RotateAppShortcut`,
`DisableAppShortcut`, `SetAppShortcutIcon` and `ClearAppShortcutIcon`, the
manage page's Home screen section. Every credential type may call them. Each
names the App by id or current slug and answers the resulting `shortcut`:
`enabled`, `url` (the page's address, unset while it is off), `icon_source`
(`shortcut`, `app` or `monogram`) and `icon_path` (a 256-pixel PNG, unset while
the page is off). Enabling a page that is on keeps its address; `rotate`
replaces it and answers `APP_SHORTCUT_OFF` (`failed_precondition`, logical
status 409) when the page is off; `disable` forgets it. The address is not a
secret, so `GetAppShortcut` returns it again. `SetAppShortcutIcon` takes what
`SetAppIcon` takes, whether the page is on or off. See
[An App on the home screen](app-home-screen.md) and `hatch app shortcut` in the
[CLI README](../packages/hatch-cli/README.md).

### App slug rename

`AppService` adds `RenameApp`, which changes an App's slug (the name in its
`/app/<slug>` address) through the same domain service as the Web UI's manage
page: the same slug rules, the same conflict check and the same
`dashboards.updated` event that makes open desks re-read their widget
addresses. Every credential type may call it. The request names the App by id
or current slug (`id`) and gives the new `slug`; Protovalidate rejects a slug
that is not lowercase letters, digits and hyphens starting with a letter or
digit, or is longer than 64 characters. The response carries `id`, `slug`,
`previous_slug` and `changed`; renaming an App to the slug it already has
changes nothing and answers `changed: false`, which Proto3 JSON leaves out.
A slug another App holds answers `APP_SLUG_TAKEN` (`already_exists`, logical
status 409).

The platform remembers the slugs an App left. An address at an old slug
(`/app/<old>/...`, including the App's `/embed/` frame) keeps reaching the
renamed App, and the Web UI redirects such a page to the current slug, until
another App takes the old slug by create or rename: the App that holds a slug
always wins, and taking it ends the old App's claim for good. Only addresses
follow this history. `RenameApp` and every other RPC that names an App match
its id or current slug only, so an old slug answers `NOT_FOUND`, and an old
slug is free for another App to take. The one exception is a read: `GetApp`
with `by_address` takes `id` as an address does, so a client can follow an old
link (`hatch app get <old-slug> --by-address`). See `hatch app rename` in the
[CLI README](../packages/hatch-cli/README.md).

### Account and homepage

`AccountService` and the homepage calls of `PreferenceService` act on the
calling user; a Run credential acts for the user who sent the prompt its run
answers, and a Run without one gets `CONFLICT`.

- `GetName` and `SetName` read and replace the user's nickname. A blank name is
  refused with `BAD_REQUEST`. Better Auth's `/update-user` stays for clients
  with a login session, but an API key or a Run cannot use it.
- `GetAvatar`, `SetAvatar` and `ClearAvatar` read, replace and remove the
  user's avatar. The image rules are those of App icons.
- `ListLoginSessions` lists the user's active login sessions, never with a
  token, and `RevokeLoginSession` signs one out. `revoked` is false for an id
  the user has no active session for, whoever's it is. The session that
  authenticates the call is refused with `LOGIN_SESSION_CURRENT`
  (`failed_precondition`, logical HTTP 409). An API key or a Run is no
  session, so with those `current` is false everywhere and any session of the
  user can be signed out.
- `ChangePassword` checks the current password, stores the new one (8 to 128
  characters) and signs out every login session but the one that authenticates
  the call; for an API key or a Run that is every session. API keys keep
  working. The session that stays keeps its ID and what is registered for it.
  In a browser, whose session is a cookie, the answer sets a new one
  (`Set-Cookie`, the only RPC that does) and a copy of the old one stops
  working. A Bearer session keeps its token, as its holder could not be
  handed another, so somebody who copied that token is not signed out;
  signing out of that session ends it. `PASSWORD_INCORRECT` and
  `PASSWORD_NOT_SET` are `failed_precondition`, logical HTTP 409. Of two
  changes at once one is refused with `CONFLICT`.
- `ListApiKeys`, `CreateApiKey` and `RevokeApiKey` manage the user's API keys.
  Only the answer of `CreateApiKey` holds the key. A key can revoke itself.
- `ListPasskeys`, `RenamePasskey` and `DeletePasskey` manage the user's
  passkeys. Adding one is a WebAuthn ceremony of Better Auth in a browser.
- `GetHomepage` and `SetHomepage` read and replace the page the platform opens
  on: a built-in page, a dashboard, or an App (by id or slug) with an optional
  entry point. A target that is gone or has no page is refused with
  `HOMEPAGE_UNAVAILABLE` (`failed_precondition`, logical HTTP 409); one that
  goes away later is kept and read with `available: false`.

### Agent Runner status and what is stored with a version

`GetAgentRunnerStatus` returns the connected Agent Runners, the Agent runs in
progress and the state of their leases, as Settings → Agent runner shows them.
`GetAppReleaseBuildLog` returns the build log stored with a version of an
App's history; for versions older than deployments it is the only one.
`GetAppReleaseArtifact` streams what the version was built into as a gzipped
tar: a description (file name, size, SHA-256), then its chunks. Each entry of
the history `GetApp` returns (`view.deployments`) says what can be done with
the version: `canRollback` with `rollbackBlockedCode` (`database`, `dataTable`
or `databases`, the reason in `rollbackBlockedReason`), `dataSchemaMismatch`,
`sourceOnMaster` (its commit can be built again; `null` when that could not be
told), `hasBuildLog` and `hasArtifact`.

### App cron jobs

`AppService/RunAppCronJob` runs one job of the live manifest's `cron` list and
waits for the backend, up to 5 minutes. A run that failed is an answer with
`ok: false`, also when the backend never responded (`status` absent, the reason
in `detail`); an unknown job answers `NOT_FOUND`. `ListAppCronRuns` pages
scheduled and manual runs newest first with `job`, `limit` (1-200) and
`next_cursor`. Task schedules are `ListAppTaskRuns`.

### Deleting a retained App database

`AppService/DeleteAppSqlDatabase` and `DeleteAppDataTableDatabase` permanently
delete a database whose capability the live deployment has turned off, and keep
the App. Otherwise they answer `CONFLICT`. `DeleteAppSqlDatabase` and
`QueryAppDb` answer `APP_DATABASE_NOT_PROVISIONED` (`failed_precondition`, 409)
when the App has no SQL database. The answer has the database name
and, when it could be read just before, its size and tables. When the drop
fails the App keeps its record and the call can be repeated.

### App archive and delete

`AppService/ArchiveApp`, `UnarchiveApp` and `DeleteApp` take an App's `id` or
current slug and run the same domain functions as the manage page
(`src/server/apps/manage.ts`). All three wait for a release of that App in
progress, so a client needs a generous deadline.

`ArchiveApp` and `UnarchiveApp` answer `id`, `slug`, `status` and `changed`;
an App already in the asked state keeps its status. `DeleteApp` cannot be
undone and answers the deleted App's `id`, `slug` and `name`. It archives the
App first, then drops its databases and removes its files; when one of these
fails the call fails, the App stays archived and the call can be repeated.
Notifications the App
sent stay in the history under its name. An unknown or already deleted App
answers `NOT_FOUND`.

## Errors and recovery

Errors use the standard Connect envelope and canonical codes. Protovalidate
failures return `invalid_argument` with structured violations. The shared
`PublicError` detail preserves business `code` and logical `http_status` for CLI
classification. Connect HTTP status follows the protocol: for example, size
failures are `resource_exhausted` (429), with logical status 413 in the detail.
Unexpected errors and decoder failures do not expose exception or input text.

The CLI retains its exit codes, credential redaction, cancellation, timeouts and
redirect refusal. A deployment explicitly rejected by the platform can clear
its pending journal. Cancellation, timeout, network loss or an otherwise unknown
outcome retains the journal: inspect remote source/version before retrying.
Mutations are never automatically retried.

## Verification and release

Platform and CLI switch together. Old REST clients must upgrade; rollback
requires reverting the paired platform/CLI release. This change has no database
or historical App/Workflow migration and changes no deployed-App/Workflow
compatibility constant or Platform/Runner protocol version.

Use disposable PostgreSQL and a private `HATCH_DATA_DIR`, never production data.
After `pnpm build`, run:

```sh
HATCH_AUTH_TEST_DATABASE_URL=postgres://... pnpm exec vitest run --project unit \
  src/server/platform-api/auth.integration.test.ts
HATCH_PLATFORM_TEST_DATABASE_URL=postgres://... pnpm exec vitest run --project unit \
  src/server/platform-api/lifecycle.integration.test.ts
```

These suites skip without explicit database opt-in. A skipped suite is not
acceptance. The lifecycle suite exercises actual production routes and the
packaged CLI; auth coverage uses real Better Auth and Run credentials.
