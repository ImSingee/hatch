# Agent CLI coverage of platform capabilities

The platform Agent reaches every platform capability through the `hatch` CLI
with its Run credential; it has no Agent Tool for one. All methods below use
Connect RPC under `/api/rpc/hatch.platform.v1`, except source transfer, which
uses Git smart HTTP under `/api/git` (see below). Every valid native session,
API key or Run JWT has full public authority. The shared contract and SDK are
shipped with the same platform build.

The App Tools listed first were removed in favour of these commands, together
with the Runner's bundle checkouts and the internal `/internal/api/apps*`
routes they used (Platform/Runner protocol 23). Their names stay in the chat UI
so saved transcripts keep rendering.

| Removed Tool         | CLI                                                    | Public API / shared behavior                                                                                                                                                 |
| -------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| list_apps            | app list                                               | AppService/ListApps; currentVersion, compatibility, capabilities                                                                                                             |
| get_app              | app get                                                | AppService/GetApp; `--by-address` also takes a slug from before a rename; full safe inspection, URLs, runtime, `frontend.runtime`/`frontend.nshVersion`, history             |
| checkout_app         | app clone / update / adopt                             | GetApp, Git fetch, SdkService/GetSdk, AssociateAppSession; frozen preparation                                                                                                |
| create_app           | app create                                             | AppService/CreateApp; template, pin, directory, SDK, ID/slug/path/recovery                                                                                                   |
| deploy_app           | app push / deploy / deployments                        | Git push, CreateAppDeployment, local build + UploadAppDeploymentArtifact or Builder, Watch/Get/List/Cancel                                                                   |
| rollback_app         | app rollback                                           | AppService/RollbackApp; compatibility and forward-only data/source recovery                                                                                                  |
| query_app_db         | app db query                                           | AppService/QueryAppDb; registered DB lifecycle lock, DDL/DML, caps/cancellation; no implicit provisioning                                                                    |
| query_app_kv         | app kv list/get/set/delete                             | AppService/QueryAppKv; empty/large UTF-8, masking/reveal, preserve/clear secret, pagination                                                                                  |
| query_app_data_table | app data-table inspect/query/get/mutate/migrations/sql | AppService/QueryAppDataTable; schema/counts, JSON, cursors/revision, long values shortened when asked and read whole with get, atomic mutations, schema history, bounded SQL |

The Agent system prompt and the preloaded Skills (`skills/`) direct the
platform Agent to the CLI: the prompt names the command groups and the shared
`--json`, `--yes`, `--limit`/`--cursor`, `--file` and `outcome_unknown`
conventions, each Skill names the commands for its task, and `hatch help`
covers the remaining flags. A checkout made by the removed `checkout_app` Tool
in an older chat is taken over with `app adopt`.

After deploying, the Agent calls the `report_deployed_apps` Tool with the ids
of the Apps it deployed in that turn. It changes no platform state; the chat
reads its arguments to show the deployed Apps with their open actions, as it
read `deploy_app` calls before.

The capabilities below never had an Agent Tool.

| Capability             | CLI                                                                                                                     | Public API / shared behavior                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App docs               | app docs list / get / rpc                                                                                               | AppService/ListAppDocs, GetAppDoc, GetAppRpcReference; current deployment's external docs, webhook/RPC endpoints, raw Markdown, and the RPC reference generated from its proto (the API section of the manage page)                                                                                                                                      |
| App icon               | app icon get / set / clear                                                                                              | AppService/GetAppIcon, SetAppIcon (file bytes or candidate id), ClearAppIcon; validated and re-encoded                                                                                                                                                                                                                                                   |
| App home-screen page   | app shortcut get / enable / rotate / disable, icon set / clear                                                          | AppService/GetAppShortcut, EnableAppShortcut, RotateAppShortcut, DisableAppShortcut, SetAppShortcutIcon (file bytes or candidate id), ClearAppShortcutIcon; the manage page's Home screen section. Exception: adding the icon happens in the phone's own browser                                                                                         |
| App slug               | app rename                                                                                                              | AppService/RenameApp; the manage page's rename: validation, APP_SLUG_TAKEN, old slug reaches the App until another App takes it, `dashboards.updated` event                                                                                                                                                                                              |
| Test Apps              | app test create / list / link / extend / delete, app deploy --test-app                                                  | AppService/CreateTestApp, SetTestAppLifetime, CreateTestAppLink, ListApps, DeleteApp; made only through the CLI, the Web UI shows what a test App tests and when it is deleted. The delete command refuses any other App, the DeleteApp RPC does not                                                                                                     |
| App archive, delete    | app archive / unarchive / delete                                                                                        | AppService/ArchiveApp, UnarchiveApp, DeleteApp; the manage page's menu. Repeating an archive or unarchive changes nothing; delete needs `--delete-all-data`, archives first and stays repeatable when a database or its files cannot be removed                                                                                                          |
| App cron               | app cron run / runs                                                                                                     | AppService/RunAppCronJob, ListAppCronRuns; the Operations panel's Run now and history, plus a job filter and paging                                                                                                                                                                                                                                      |
| App database deletion  | app db delete / app data-table delete-database                                                                          | AppService/DeleteAppSqlDatabase, DeleteAppDataTableDatabase; only a database the live version no longer uses; `--delete-sql-data` / `--delete-table-data`; prints what was there                                                                                                                                                                         |
| Image models           | image-model list / add / update / remove                                                                                | ImageService/ListImageModels, CreateImageModel, UpdateImageModel, DeleteImageModel; provider keys never exposed                                                                                                                                                                                                                                          |
| Providers              | provider list / get / catalog / add / update / remove / test / fetch-models                                             | ProviderService, CatalogService/ListCatalogProviders; presets, write-only API keys (`hasApiKey`), test prompt                                                                                                                                                                                                                                            |
| Models                 | model list / add / update / enable / disable / remove / set-kind                                                        | ModelService; chat and image models, catalog link, chat metadata overrides and resets, kind like the Web field                                                                                                                                                                                                                                           |
| Model catalog          | model catalog list / status / refresh / settings                                                                        | CatalogService/ListCatalogModels, GetCatalogStatus, RefreshCatalog, UpdateCatalogSettings                                                                                                                                                                                                                                                                |
| Image generation       | image generate                                                                                                          | ImageService/GenerateImages; 1 to 4 one-day candidates, optional subject/glyph tile composition, hourly cap                                                                                                                                                                                                                                              |
| Themes                 | theme get / set / reset (personal; `--app` for one App), apps, list / create / update / delete / check (shared library) | ThemeService/GetTheme, SetTheme, ResetTheme for the caller's own active theme, accent and dock labels; GetAppTheme, SetAppTheme, ResetAppTheme, ListAppThemes for the theme and accent the caller gave one App; ListThemes, CreateTheme, UpdateTheme, DeleteTheme, ValidateTheme on the shared library (presets and custom themes); clients restyle live |
| Personal pins          | pin list / add / update / remove / move / reorder                                                                       | PinService; the caller's App pins (several per App), dashboard pinned flags, App pin and dashboard order                                                                                                                                                                                                                                                 |
| Dashboards             | dashboard list / get / create / update / delete, dashboard save, dashboard widget available / add / layout / remove     | DashboardService; settings, auto-refresh, widget placement and per-breakpoint layout; `dashboards.updated` event                                                                                                                                                                                                                                         |
| Agent chats            | agent session list / rename / delete                                                                                    | AgentService/ListSessions (paged, with each chat's activity; `--app` takes an App id or current slug), RenameSession, DeleteSession; a Run cannot delete the chat it runs in                                                                                                                                                                             |
| Preferences            | preferences get / set                                                                                                   | PreferenceService Agent, Desk and InterfacePreferences; queue/steer default, background time, UI language                                                                                                                                                                                                                                                |
| Server info            | server info                                                                                                             | ServerService/GetServerInfo; commit and commit time of the running server build, as on Settings → About                                                                                                                                                                                                                                                  |
| Agent Runner status    | server agent-runner                                                                                                     | ServerService/GetAgentRunnerStatus; connected Runners, active runs and their leases, the same snapshot as Settings → Agent runner                                                                                                                                                                                                                        |
| Homepage               | homepage get / set                                                                                                      | PreferenceService/GetHomepage, SetHomepage; the caller's start page, where it leads now and the Apps that can be one, the same service as Settings → Homepage                                                                                                                                                                                            |
| Nickname               | account name get / set                                                                                                  | AccountService/GetName, SetName; the caller's own nickname with the rule of the Web form, written as Better Auth's `/update-user` writes it, which needs a login session                                                                                                                                                                                 |
| Avatar                 | account avatar get / set / clear                                                                                        | AccountService/GetAvatar, SetAvatar, ClearAvatar; the caller's own avatar, validated and re-encoded                                                                                                                                                                                                                                                      |
| Login sessions         | account session list / revoke                                                                                           | AccountService/ListLoginSessions, RevokeLoginSession; the caller's signed-in browsers, apps and CLIs without tokens, the same service as Settings → Account; the session of the call itself is refused                                                                                                                                                   |
| Password               | account password set                                                                                                    | AccountService/ChangePassword; the rules of Better Auth's `/change-password`, which the Web form uses and which needs a login session. The calling session stays, every other one is signed out                                                                                                                                                          |
| API keys               | account api-key list / create / revoke                                                                                  | AccountService/ListApiKeys, CreateApiKey, RevokeApiKey; the keys of Settings → Account, made by Better Auth. The key itself is in the answer that creates it only                                                                                                                                                                                        |
| Passkeys               | account passkey list / rename / delete                                                                                  | AccountService/ListPasskeys, RenamePasskey, DeletePasskey; adding one is a WebAuthn ceremony, so only a browser can                                                                                                                                                                                                                                      |
| Runs of every App      | app task runs --all                                                                                                     | AppService/ListTaskRuns; status filter and paging over the same query as the Executions page, which shows the newest 100                                                                                                                                                                                                                                 |
| Build log of a version | app deployments build-log                                                                                               | AppService/GetAppReleaseBuildLog; the log stored with a version in the history, also for versions older than deployment requests                                                                                                                                                                                                                         |
| Files of a version     | app deployments artifact                                                                                                | AppService/GetAppReleaseArtifact; what a version was built into, as the download of the manage page's history gives it                                                                                                                                                                                                                                   |
| Platform UI            | server platform-ui                                                                                                      | ServerService/GetPlatformUiPackage; the signed platform UI package the native hosts load (version, host contract, build, digest, release key), and the package itself with `--out`                                                                                                                                                                       |
| Tailscale              | server tailscale status / connect / disconnect                                                                          | TailscaleService; the manager behind Settings → Tailscale. The auth key is read from a file or stdin                                                                                                                                                                                                                                                     |
| Users                  | user list / delete                                                                                                      | UserService/ListUsers, DeleteUser; Settings → Users. Accounts are created only by signing up in the browser                                                                                                                                                                                                                                              |
| Sign-up                | user signup get / set                                                                                                   | UserService/GetSignupSettings, UpdateSignupSettings                                                                                                                                                                                                                                                                                                      |

`frontend` in `app get` reports how the live deployment's frontend runs:
`runtime` is `web` (a React page) or `native` (NSH TSX in the platform's
player), and `nshVersion` is the NSH release a native frontend was built with
(`null` for `web`). It is read from the deployment's normalized manifest, so
a rollback reports the rolled-back runtime. The web player and its host
bridge add no command: they are how a frame renders an App, the same as the
Web UI, and the bridge's requests are the existing App RPC and Data API
calls (see [Native App runtime](app-native-runtime.md)).

Each widget's `runtime` (`web` or `native`, see
[Native App runtime](app-native-runtime.md#manifest)) is in the deployment's
normalized manifest, which `app deploy` and `app deployments get` print,
and `dashboard get` and `dashboard widget available`
print it for every placed and available widget (`DashboardWidget.runtime`,
`AvailableWidget.runtime`). The Desk's native widget frames add no command:
placing, sizing, refreshing and removing a widget are the existing dashboard
commands and the Desk's refresh, whatever the widget's runtime.

`app create`, `clone`, `update` and `adopt` prepare a native App's checkout
with the `nsh.json` and `app/tsconfig.json` a deploy generates (the SDK from
`SdkService/GetSdk` carries them; the CLI adds the App's name, id and entry),
so the Agent runs `nsh check`, `nsh test` and `nsh build` from the App root.
No command changed; new Apps are created with a native frontend.

Image models are the provider models of kind `image`; `image-model` keeps
its own commands (backed by `ImageService`), and `model add --kind image`,
`model update` and `model remove` reach the same rows through `ModelService`.
See [App icons](app-icons.md) and the section below.

The Web UI language (Settings → Appearance → Language) is a personal
preference of the user, read and set with `preferences get` / `preferences set
--language` (or `--clear-language`, which picks none) through
`PreferenceService/GetInterfacePreferences` and
`UpdateInterfacePreferences`, which use the same
`src/server/interface-preferences.ts` service as the Settings Server Functions
(`src/server/interface-preference-settings.ts`). Each browser only caches the
last language it showed. The platform UI's Me section reads it at sign-in
and sets it through the same RPCs, so the Hatch apps follow it too.

Source transfer and release are separate. `push` and the fetch behind `clone` /
`update` / `adopt` speak Git smart HTTP at `/api/git/app/<id>.git`; `deploy`
pushes, then creates a deployment of the pushed commit
(`AppService/CreateAppDeployment`; `--commit` deploys a commit already on
`master` without pushing). The platform's optional dedicated Builder builds
it by default, or with `--local` the CLI builds it where it runs and uploads
the build package to that deployment (`UploadAppDeploymentArtifact`); a
Builder deployment without a configured, online Builder is refused
(`BUILDER_UNAVAILABLE`, `BUILDER_OFFLINE`). The platform executes nothing
from the package; it evaluates the commit's own `manifest.ts` in the sandbox
to bind the release's privileges to the commit. `hatch app deployments list|get|logs|build-log|artifact|cancel`, `app rollback`
and `app deploy --commit` (Redeploy) cover every read and mutation of
deployments that the manage page offers, and
`hatch app deployments queue` (`ListDeploymentQueue`) and `hatch server info`
(its `builder` status, `GetServerInfo`) cover Web Settings → Builder (its Redeploy button is
`app deploy --commit <sha>`); logs stream over
`WatchAppDeploymentLogs`. Two deliberate deviations from the CLI rules:

- `push` and source fetch are not backed by a Connect RPC. Git is the public
  contract for source transfer; the endpoint accepts the same credentials as
  the RPCs (session token, API key or Run JWT, with no gate on credential
  type) and associates a pushing Run with its App, as deploy does.
- `git-credential get` prints the current credential although it is not a
  create or rotate command. The Git credential-helper protocol requires it;
  the command only answers for the logged-in platform URL.

CLI extends local checkout output with head/master, dirty/status,
replacedExisting/synchronizedExisting and preparation. Text and JSON modes retain
the complete result. CLI adopts only proven Agent checkout identity/history and
never modifies the original origin or resets dirty source. Empty canonical
source creates a recoverable empty Git checkout, never a second resource.

Preparation covers both build toolchains, selected by the committed lockfile
as on the platform: a `pnpm-lock.yaml` source is reproduced with the same
frozen pnpm install and the platform's pinned `typescript`/`esbuild` versions
from `SdkService/GetSdk`; a `deno.json` + `deno.lock` source keeps the Deno
preparation. The pnpm toolchain adds no command, Agent Tool, public RPC method
or CLI exception; `GetSdk` only gains tool versions and generated files. A
local deployment build runs the same build as the Builder
(`src/app-build/produce.ts`) with those pinned versions, `GetSdk.tooling`
also naming the NSH version and whether the platform has a Builder.

The production HTTP/PostgreSQL suite in
`src/server/platform-api/lifecycle.integration.test.ts` covers session/key/Run
auth, the full CLI lifecycle, migration approval and retained data, data
commands, and PostgreSQL-observed cancellation. Workspace concurrency/recovery
cases run real child processes/Git in
`packages/hatch-cli/src/workspace.test.ts`. Domain security/migration
regressions remain part of the unit suite. The tests require
an isolated database and a production build; a skipped suite is not evidence.

Local acceptance records should distinguish observed outputs/side effects,
programmatic quality gates, installed-package/container results, and genuinely
untested operating systems. No host credential injection/renewal,
storage/key management or durable operation service is part of this feature.

## The platform UI's Me section: host-bound exceptions

Me in the platform UI (`packages/hatch-platform-ui`) reads and sets only
what the CLI already covers: the account (`auth status`), the instance's commit
(`server info`), the language and how messages reach a working Agent
(`preferences get` / `set`), the theme and accent (`theme get` / `set` /
`list`) and the library of themes (`theme create` / `update` / `delete` /
`check`), the Apps' backends (`app backend list` / `start` / `stop` /
`restart`), the Builders and the deployment queue (`server info`,
`app deployments queue` / `cancel`), the Agent Runner
(`server agent-runner`) and the account page (`account name` / `avatar` /
`password` / `passkey` / `api-key` / `session`, `homepage get` / `set`,
`preferences set --background-app-minutes`; `app get` prints the pages an App
names for the homepage). App details read what `app get` and `pin list` print. Three of its
actions belong to a host or a browser and have no CLI command:

- Sign out (`hatch.host.session.signOut`) ends the host's own login on the
  device: its push registration, its token and its App sessions. The CLI
  signs its own profile out with `hatch auth logout`.
- Add passkey opens the Web's `/passkeys/add`: making one is a WebAuthn
  ceremony, which only a browser page of the instance can do.
- Open source licenses (`hatch.host.licenses.show`) shows the notices of
  what the host app bundles, which only the app has.

## The platform UI's instance picker: host-bound exceptions

The instance picker manages what a native app keeps on its
device: the instances it signs in to and their sessions. It adds no RPC and
has no CLI command of its own; the CLI does the same for its own profiles:

- Adding an instance (`hatch.host.instances.add`) checks that the address
  answers as a Hatch instance (an anonymous `AuthService/GetStatus` refused
  with `unauthenticated`) and saves it on the device. The CLI names an
  instance per profile (`hatch auth login --url`).
- Signing in (`hatch.host.signIn.*`) is Better Auth's device login under the
  app's own client (`hatch-mobile` or `hatch-desktop`), approved in the
  browser: bound to the native login session it creates. The CLI signs in
  with the same flow under `hatch-cli` (`hatch auth login`).
- Switching (`hatch.host.instances.select`, `instances.choose`) and removing
  (`hatch.host.instances.remove`, which signs out there first) change which
  session the app uses. The CLI switches with `--profile` and signs out with
  `hatch auth logout`.

## The platform UI's two panes: host-bound exceptions

How the platform UI lays itself out on the device it runs on has no CLI
command, since it changes nothing on the instance and the CLI has no
screen to lay out:

- Folds (`hatch.host.window.changed`) report where the
  device's display folds, so the UI places its columns on either side.
- Open beside shows a running App in a second column of the same window.
  The App runs as when Apps opens it, and Apps stay reachable from the CLI
  with `app get` and their own commands.

## Android widgets and Live Activities: device-bound exceptions

What an App sends is on the instance, and the CLI covers it: `app glance
widgets`, `app glance activities` and `app glance end`, with `app native
grant` / `revoke` for who may send. Two choices exist only on the phone and
have no CLI command:

- Which App's widget a placed home-screen widget shows, chosen as it is
  placed. The choice belongs to that launcher's widget and leaves with it.
- Swiping an activity's notification away, which hides it on that phone and
  does not end the activity.

## Alarms, health data and consent on a device: device-bound exception

The alarms a native App set, the health data on a phone, and what a device's
user allowed its Apps (`docs/alarms.md`, `docs/health.md`,
`docs/app-native-runtime.md`, "Device consent"), are kept on that device. The instance never hears of them, so there is no RPC and no
command; the user sees and withdraws what they allowed in the client (Me, "App
permissions"), and the App itself lists its alarms with `alarms.list`. Whether an App
may use them at all is its `alarm` or `health` grant: `hatch app native list / grant /
revoke`.

## Sound and video on a device: device-bound exception

What a native App plays with `media`, its queue and where it stopped
(`docs/media.md`) belong to the player of one device. The instance never hears
of them, so there is no RPC and no command; the App itself reads them with
`media.status`. Whether an App may play at all is its `media` grant:
`hatch app native list / grant / revoke`.

## The desktop app's own updates: device-bound exception

The desktop app (macOS and Windows) looks for a newer version of itself on the
central server and replaces itself after the user agreed
(`clients/desktop/README.md`, "Updates"). That is an installation on one
computer: no instance knows it, so there is no RPC and no CLI command.

## The application of one App: device-bound exception

The macOS app makes an application of one App on the computer it runs on, with
the App's name and icon, opens it and removes it (`hatch.host.standalone.*`,
`docs/platform-ui-host.md`; `clients/desktop/README.md`, "The application of
one App"). It is a bundle in that user's `~/Applications`, signed there for
that Mac alone. No instance knows of it, so there is no RPC and no CLI command.

## Files, links, the clipboard and sharing of an App: device-bound exception

A native App has the user pick a file, saves one, opens a link, copies a text or
opens the share sheet on the device in front of the user
(`docs/app-native-runtime.md`, "Files, links, the clipboard and sharing"). It is
no setting and no grant, and the instance keeps nothing of it, so there is no
command. What an upload does in the App's backend can be tried with
`hatch app invoke webhook <app> --streamed --file`.

## An App in full screen: device-bound exception

Whether an App fills the screen (`docs/app-native-runtime.md`, "Full screen")
is a state of the screen it is on, entered by a touch there and never sent to
the instance, so there is no command for it. Whether an App may do it at all
is its `fullscreen` grant: `hatch app native list / grant / revoke`.

## An App's HTTP server on a device: device-bound exception

A native App can answer other devices on the network of the Mac, phone or
tablet it runs on (`docs/device-http.md`). The server, its link and the user's consent exist
on that device alone and are never sent to the instance, so no command lists
or stops one: the list of Apps and "App permissions" of that device do
(`hatch.host.servers.*`, `hatch.host.consents.*`). Whether an App may have one
at all is its `device-http` grant:
`hatch app native list / grant / revoke`, with `--param access=open` for a
server that everyone on the network may ask.

## Notification center: CLI only, no Agent Tool

`hatch notification ...` (history, test/send/update/recall/delete/respond/retry, sources, APNs status and keys,
destinations, webhooks, groups, routes, response routes and channels) calls
`NotificationService` and has no Agent Tool counterpart: the platform Agent
uses the CLI for platform capabilities. The
service accepts sessions, API keys and Run JWTs alike, and every online CLI
command refreshes Run credentials in `packages/hatch-cli/src/main.ts`. A Run
has no user, so its group and destination sends come from source `platform`
named `Hatch Agent`. Device registration is bound to a native login session,
is done by the phone app and the native hosts of the platform UI
(`hatch.host.push.*`, `docs/platform-ui-host.md`), and has no CLI command.
Reading "this device" (`GetCurrentDevice`) names the destination of the
caller's native session, so it is bound to the device too; the CLI lists
every destination with `notification destination list` and renames one with
`notification destination rename`, which the platform UI's settings use. Answering from the notification itself
(`POST /api/notifications/device-response`, signed with the phone's push key)
is bound to the device as well; the CLI answers the same forms with
`hatch notification respond` (the required `--round <n>` binds the answer to the question read, as the
web and the phone app do), and a Run answers as `Hatch Agent`. Secrets (webhook signing secrets, channel
tokens) are printed only by the create/rotate commands that mint them.

`notification apns-credential list|add|replace|delete` covers Settings →
Notifications → iOS push keys (`ListApnsCredentials`, `CreateApnsCredential`,
`ReplaceApnsCredential`, `DeleteApnsCredential`): every field the form sets is a
flag, and the `.p8` key is read from `--key-file`. The default key comes from the
build or `HATCH_APNS_*` and is read-only in both. No operation is bound to a
device: a phone names only its own app, in `RegisterDevice`. The same call says
that an app is made for one App (`app_id`), which only that app can know;
`notification destination list` shows it ("only App <slug>").

`notification list --order activity` lists in the web timeline's order (last
push or content/alerting edit first) and prints that time; it uses the same
`ListNotifications` RPC and cursor rules as the timeline.

`notification update <id> --reply <json> | --reply-file <path|-> | --clear-reply`
asks a new question on the same notification (`UpdateNotification.reply` /
`clear_reply`), and `notification revisions <id>` lists earlier versions and
every answer (`ListNotificationRevisions`), matching the timeline's "Earlier
versions".

`notification send|update` choose the content the web timeline, phones and
destinations show, as the composer and the App SDK can: text (`--title`,
`--body`), Markdown (`--markdown <source> | --markdown-file <path|->`) or a
card (`--card <markup|json> | --card-file <path|->`), plus `--summary <line>`
and on update `--clear-summary` (`SendNotification` / `UpdateNotification`
`title`, `body`, `markdown`, `card_markup`, `card_json`, `summary`,
`clear_summary`). Card text starting with `{` is a JSON render tree, anything
else markup. The content is compiled locally with the platform's own compiler
(`packages/hatch-platform-api/notification-content-schema.ts`) before any
request, and problems are reported as `line:column` (or tree path) issues with
the code `invalid_content`. `notification get` prints
the format, summary and content (Markdown source, or a card's plain text and
canonical markup); `--json` is the full `NotificationSummary` with `format`,
`summary`, `markdown`, `content_json`, `text`, `flag`, `icon` and
`card_status`.

`notification card check (<markup|json> | --file <path|->)` and
`notification card catalog` are offline: they run the platform's card compiler
and print the component catalog without a credential or a request, so an Agent
in a Run checks a card before sending it exactly as a user does. Neither is
bound to a device or browser; there is no exception here.

`notification response-route create|update --agent [--agent-session <id> |
--chat-per-notification] [--agent-instructions <text> |
--clear-agent-instructions]` sends answers to the Agent (`agent`,
`agent_session_id`, `agent_instructions` on the response route RPCs); the
settings page offers the per-notification chat with instructions, and the CLI
also a fixed chat. A Run's `notification send` remembers its chat, so answers
come back to the Agent there.

`notification unread` and `notification mark-read (--through <id> [--at <time>] | --latest)`
read and move the caller's timeline read position (`GetNotificationReadState`,
`MarkNotificationsRead`), the same domain service as the web timeline. A Run
has no user, so in a Run they act on the platform Agent's own position.
`notification unread --after-id <id> --after-at <time>` (or `--after-time
<time>` for a position with none read) counts unread notifications from a
read position the caller had instead, as the platform UI's unread marker
does with `GetNotificationReadState`'s `after` and `after_time`. An
instance from before those fields ignores them and counts from the caller's
own position, and its answer does not say which.

`notification update <id>` updates content and alerts phones again by default,
including when the content is unchanged or no content flags are supplied.
`--silent` maps to `UpdateNotification.silent` and only changes content; it
requires at least one content flag. SDK and Channel updates use the same
domain service and `silent: true` option. No Agent Tool is added.

## Theme and pins: CLI only, no Agent Tool

The active theme, accent, dock labels and pins are personal: each user has
their own active theme (a preset or a custom theme), accent, dock labels, App
pins, dashboard pinned flags and App pin and dashboard order. The theme library
is shared, like dashboards: anyone can create, edit, duplicate and delete a
custom theme. A new user starts from the built-in defaults: `desk` with no
accent, no dock labels, no App pins, and one pinned dashboard, the default
(oldest) one. The first read or change of their dashboards pins it, exactly
once per user (`user_preferences.dashboard_defaults_applied` records that it
happened), so unpinning it sticks, and deleting dashboards never pins another
one. Users who existed before dashboards became personal count as past that
first visit. Dashboards created later stay pinned for their creator only.

`hatch theme get [--resolved]`,
`hatch theme set [--theme <id>] [--accent <name> | --clear-accent] [--dock-labels | --no-dock-labels]`,
`hatch theme list [--limit <n>] [--cursor <cursor>]`,
`hatch theme create --file <path|->`, `hatch theme update <id> --file <path|->`,
`hatch theme delete <id> --yes`, `hatch theme check --file <path|->` and
`hatch theme reset` call `ThemeService`, which reads and writes the caller's
`user_preferences` (`accent`, `dock_labels`, `theme_preset`,
`custom_theme_id`) and the shared `themes` table through
`src/server/theme-settings.ts`, the same service as the Appearance settings
page. `get`, `set` and `reset` act for the caller and give a Run no user
prompted `CONFLICT`; the library commands work for every credential, and
`check` there validates without an accent. Deleting a custom theme that other
users have active is allowed: their `custom_theme_id` is cleared and they draw
`desk`. The caller's own active theme cannot be deleted (`THEME_ACTIVE`), nor one the
caller gave a native App of theirs. When a
user's accent is unreadable on a custom theme someone else edited, that user
draws the theme's own primary. Web operation to command:

| Web UI (Settings · Appearance)                 | CLI                                           | RPC                  |
| ---------------------------------------------- | --------------------------------------------- | -------------------- |
| Theme library: choose a card (any theme)       | `theme set --theme <id>`                      | SetTheme             |
| New theme / Duplicate, then Save in the editor | `theme create --file <path\|->`               | CreateTheme          |
| Edit (or rename) a custom theme, then Save     | `theme update <id> --file <path\|->`          | UpdateTheme          |
| Delete a custom theme (confirmation)           | `theme delete <id> --yes`                     | DeleteTheme          |
| Editor problems shown on Save                  | `theme check --file <path\|->`                | ValidateTheme        |
| Accent swatches, "Theme colour"                | `theme set --accent <name>`, `--clear-accent` | SetTheme             |
| Show names in the dock                         | `theme set --dock-labels \| --no-dock-labels` | SetTheme             |
| (shown on the page)                            | `theme get [--resolved]`, `theme list`        | GetTheme, ListThemes |

A user can also give one `native` App a theme, an accent or both of its own
(`user_app_themes`, no row when both are empty). These are RPCs of their own
rather than a field of `SetTheme`, so that a CLI newer than its platform gets
`UNIMPLEMENTED` instead of changing the platform theme:

| Web UI (App · Manage · Theme)            | CLI                                                       | RPC                        |
| ---------------------------------------- | --------------------------------------------------------- | -------------------------- |
| Theme cards, "Same as Hatch"             | `theme set --app <app> --theme <id> \| --clear-theme`     | SetAppTheme                |
| Accent swatches, "Theme colour" / "Same" | `theme set --app <app> --accent <name> \| --clear-accent` | SetAppTheme                |
| Look the same as Hatch                   | `theme reset --app <app>`                                 | ResetAppTheme              |
| (shown on the page)                      | `theme get --app <app> [--resolved]`, `theme apps`        | GetAppTheme, ListAppThemes |

The page's editor sets the same fields a document file does: name,
appearance, the nine colours, radius and fonts. There is deliberately no
per-token editor; every other token is derived. `theme reset` (ResetTheme) has
no button on the page. The accent list is
`packages/hatch-design-tokens/tokens.json`; the CLI validates `--accent`
against the copy it was built with and the platform validates again, as it
does every document. A change to a user's theme is published as the
`theme.updated` platform event, with `appId` when only the theme of that App
changed. Every pin change, from
the Web UI or the CLI, is published as `pins.updated`, so an open dock
refetches without a reload. Both events name the user, and the event stream
(`/api/events`) only delivers them to that user's clients. A library change
(create, update, delete) is published to everyone as `themes.updated`, since
any user's active theme may be the one that changed.

`hatch pin ...` calls `PinService`, backed by `src/server/pins.ts`, which the
Web UI Server Functions in `sidebar.ts` and `dashboards.ts`
also call. Web operation to command:

| Web UI                             | CLI                                          | RPC                |
| ---------------------------------- | -------------------------------------------- | ------------------ |
| Sidebar pins and pinned dashboards | pin list [--limit --cursor]                  | ListPins (paged)   |
| Pin an App again (sidebar)         | pin add --app                                | PinApp             |
| App page pin toggle, on            | pin add --app --if-absent                    | PinApp (if_absent) |
| Rename a pin, set its entry point  | pin update --label / --entry / --clear-entry | UpdateAppPin       |
| Remove one pin                     | pin remove --pin                             | UnpinApp (pin_id)  |
| App page pin toggle, off           | pin remove --app                             | UnpinApp (app)     |
| Drag App pins                      | pin reorder --pin                            | ReorderAppPins     |
| Pin or unpin a dashboard           | pin add / remove --dashboard                 | SetDashboardPinned |
| Drag a dashboard                   | pin move --dashboard --before / --after      | MoveDashboard      |
| (CLI only) whole dashboard order   | pin reorder --dashboard                      | ReorderDashboards  |

Both services accept sessions, API keys and Run JWTs alike and act for the
caller's user: the session's or API key's user, or for a Run the user who sent
the prompt it answers. A Run no user prompted gets `CONFLICT`, since there is
nobody whose settings it could change. Neither has a device- or browser-bound
operation, so there is no CLI exception. Another user's pin id is `NOT_FOUND`.
`hatch app create` pins the new App for the same user (none for a Run no user
prompted), and `hatch dashboard create` pins the new dashboard for them and
for nobody else, so other users find it at the end of their order, unpinned
unless their first visit pins it as the oldest dashboard. `dashboard list` and
`get` report the caller's pinned flag and order (a Run no user prompted sees
every dashboard unpinned, oldest first). Reordering moves the listed ids to
the front and keeps the rest in their relative order; unknown or repeated ids
are rejected, for the Web UI as well.

On a phone's width, whether a browser shows a dashboard's widgets one a page or
in one column is kept in that browser only; it is not a platform setting, so it
has no command.

## Dashboards: CLI only, no Agent Tool

`hatch dashboard ...` calls `DashboardService`, backed by
`src/server/dashboard-service.ts`, which the desk's Server Functions in
`src/server/dashboards.ts` also call. The layout editor saves a whole draft
at once, and so does `dashboard save`; `dashboard widget add`, `layout` and
`remove` change one widget. All commit through the same path and lock, so
they leave the same normalized layouts. Every change, from
either surface, is published as `dashboards.updated`, so an open desk
refetches without a reload. Web operation to command:

| Web UI                                         | CLI                                           | RPC                          |
| ---------------------------------------------- | --------------------------------------------- | ---------------------------- |
| Dashboard switcher, Manage dashboards          | dashboard list [--limit --cursor]             | ListDashboards (paged)       |
| The desk: widgets and their layout             | dashboard get                                 | GetDashboard                 |
| New dashboard                                  | dashboard create                              | CreateDashboard              |
| Rename, edit description, auto-refresh menu    | dashboard update                              | UpdateDashboard              |
| Delete dashboard                               | dashboard delete --yes                        | DeleteDashboard              |
| Add widget panel: widgets on offer             | dashboard widget available [--limit --cursor] | ListAvailableWidgets (paged) |
| Add widget                                     | dashboard widget add                          | AddDashboardWidget           |
| Drag, resize or size buttons, per layout width | dashboard widget layout --breakpoint …        | SetDashboardWidgetLayout     |
| Remove widget                                  | dashboard widget remove                       | RemoveDashboardWidget        |
| Save the edited layout, conflict check         | dashboard save --file … [--remove-missing]    | SaveDashboardLayout          |
| Pin, unpin, reorder dashboards                 | pin add / remove / move --dashboard           | PinService                   |

The editor snaps a drag to the nearest valid footprint; the CLI instead
rejects a size the widget does not declare and names the sizes it does
(`SaveDashboardLayout.exact`).
`DashboardService` accepts sessions, API keys and Run JWTs alike and has no
device- or browser-bound operation, so there is no CLI exception.
`WorkspaceService.SetDashboardAutoRefresh` stays for the mobile client and
calls the same service.

## Device background tasks: device-bound exception

The tasks a native App registers with `backgroundTasks`, when they are due
and how their last runs went are kept on the phone that runs them
(`docs/background-tasks.md`). The instance never hears of them, so there is no
RPC and no command; the App itself shows them with `backgroundTaskStatus`.
Whether an App may use them at all is its `background-task` grant:
`hatch app native list / grant / revoke`.

## Providers, models and the model catalog: CLI only, no Agent Tool

`hatch provider ...`, `hatch model ...` and `hatch model catalog ...` call
`ProviderService`, `ModelService` and `CatalogService`
(`src/server/platform-api/model-rpc.ts`), which use the same
`src/server/provider-service.ts`, `src/server/provider-models.ts` and
`src/server/model-catalog/` services as the Settings → Providers page
(Server Functions in `src/server/providers.ts`). The chat model picker
remembers the last picked model and thinking level in that browser only, as
it did before the catalog; it is per-browser state, not a platform setting,
so it has no command. Web operation to command:

| Web UI                                             | CLI                                                 | RPC                                                     |
| -------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------- |
| Providers list                                     | provider list                                       | ListProviders                                           |
| Provider page with its models                      | provider get / model list --provider                | GetProvider / ListModels                                |
| Add provider gallery (presets, key link)           | provider catalog                                    | ListCatalogProviders                                    |
| Add provider (preset or custom, key, models)       | provider add                                        | CreateProvider                                          |
| Edit provider, replace key, enable switch, preset  | provider update                                     | UpdateProvider                                          |
| Delete provider                                    | provider remove --yes                               | DeleteProvider                                          |
| Test connection                                    | provider test                                       | TestProvider                                            |
| Fetch models from the provider                     | provider fetch-models                               | ListRemoteModels                                        |
| Add model (catalog search, metadata)               | model add, model catalog list                       | CreateModel, ListCatalogModels                          |
| Edit model, metadata overrides, reset to catalog   | model update (--reset / --reset-all / --clear-name) | UpdateModel                                             |
| Model enable switch                                | model enable / disable                              | UpdateModel (enabled)                                   |
| Model Category field                               | model set-kind, model update --kind                 | SetModelKind, UpdateModel (kind)                        |
| Delete model                                       | model remove --yes                                  | DeleteModel                                             |
| Drag providers into order                          | provider reorder                                    | ReorderProviders                                        |
| Drag a provider's models into order                | model reorder --provider                            | ReorderModels                                           |
| Catalog status, check for updates, update settings | model catalog status / refresh / settings           | GetCatalogStatus, RefreshCatalog, UpdateCatalogSettings |

API keys are write-only on every surface: the CLI reads one only from
`--api-key-file <path|->`, never from an argument value, and responses carry
`hasApiKey` instead. The services accept sessions, API keys and Run JWTs
alike and have no device- or browser-bound operation, so there is no CLI
exception. `AgentService/GetModelCatalog`, the per-chat model picker data,
stays session-only (see Known gaps). No Agent Tool is added.

`provider list`, `provider catalog`, `provider fetch-models` and
`model catalog list` all page with `--limit`/`--cursor`.

For built-in web search, `model add` and `model update` accept
`--native-web-search` or `--no-native-web-search`; `model update --reset
native-web-search` follows the catalog again. `model list` reports the
effective value and stored override, and `model catalog list` reports the
model's catalog value.

A provider that cannot be reached, refuses the model list or answers
something other than JSON is reported as `BAD_REQUEST` with the provider's
message (exit 2), because the fix is in the provider's settings. Changing a
provider's base URL or API type requires the API key again, so a stored key
never follows the provider to a new endpoint.

## App backend runtime: CLI only, no Agent Tool

`hatch app backend list|status|start|stop|restart` calls
`AppService/ListAppBackends`, `GetAppBackend`, `StartAppBackend`,
`StopAppBackend` and `RestartAppBackend`, which use the same
`src/server/apps/backends.ts` service as the Backends page and the App
Operations panel. Sessions, API keys and Run JWTs have the same authority, and
no operation is bound to a device or browser. The CLI covers every Web UI
action, including the force stop the UI offers for draining instances
(`stop --force`), and additionally offers `restart --force`. No Agent Tool is
added.

## App docs: CLI only, no Agent Tool

`hatch app docs list|get` calls `AppService/ListAppDocs` and `GetAppDoc`,
which use the same `src/server/apps/docs.ts` service as the Docs section of the
App manage page. Both read the docs published with the current deployment; an
archived or undeployed App fails with `CONFLICT`. The commands are read-only.
Sessions, API keys and Run JWTs have the same authority, and no operation is
bound to a device or browser. `app get` also lists the doc index under
`manifest.docs`. No Agent Tool is added.

`hatch app docs rpc` calls `AppService/GetAppRpcReference`
(`src/server/apps/rpc-reference.ts`). It covers what the API section of the
App manage page shows from the deployment manifest: services, methods, their
proto comments, `deprecated` and `idempotency_level`, the types they use and
the proto source, plus the same reference as Markdown. It is read-only and
has the same credential rules as `docs list|get`; an App without an RPC
service fails with `NOT_FOUND`.

## Native App packages and runtime trust: CLI only, no Agent Tool

`hatch app package <app> --out <path>` calls `AppService/GetAppPackage` and
writes the signed `.nshpkg` of the App's live native frontend, the file native
shells load; `hatch app runtime-trust [--out-dir <dir>]` calls
`AppService/GetAppRuntimeTrust` and prints (or writes, for `nsh verify`) the
instance's root public keys, release key certificates and revocation list.
Both use the same `src/server/apps/native/` services the native shells will
call, and are read-only except for two steps they finish on the way:
getting a package signs it if it was not signed yet, and reading the trust
finishes a release key revocation an earlier change left pending (a new
signed revocation list, the key's secret deleted), serving the current trust
if that fails again. There is no Web UI for either: the web player runs the deployment's
own linked module, not the package. Sessions, API keys and Run JWTs have the
same authority, and no operation is bound to a device or browser. `app get`
shows the live frontend's `frontend.runtime`, `frontend.nshVersion` and
`frontend.packageBuild`.

`hatch server platform-ui [--out <path|->]` calls
`ServerService/GetPlatformUiPackage` (`src/server/platform-ui/package.ts`,
the same service the native hosts call): without `--out` it prints the
description of the signed platform UI package the instance serves (version,
host contract, build, SHA-256, release key), and with `--out` it writes the
`.nshpkg` whole after its size and SHA-256 match. It is read-only except
that the first request signs the package, and creates the signing keys if
none exist. No Web UI shows it, and it is bound to no device or browser.

`hatch app release-key rotate [--revoke-previous --yes] [--expect-active
<key-id>]` calls
`AppService/RotateAppReleaseKey`, and `hatch app release-key revoke <key-id>
--yes` calls `AppService/RevokeAppReleaseKey`. Both run the
`rotateReleaseKey` / `revokeReleaseKey` services in
`src/server/apps/native/signing-keys.ts` and print the new trust material with
the result. The destructive step (revoking) needs `--yes`. Rotation is an
operator task done rarely and on purpose, so it has no Web UI; the CLI is its
only interface, and it works with any credential, a Run's included. No Agent
Tool is added.

## A phone app of one App: CLI only, no Web UI

`hatch app standalone <app> [--ios-bundle-id <id>] [--android-app-id <id>] --out
<dir>` writes the `hatch-app.json` and icon such an app is built from
(`docs/standalone-ios.md`, `docs/standalone-android.md`).
It reads the App with `AppService/GetApp` and its icon from
`/api/app/<id>/icon`, and changes nothing on the platform. There is no Web UI:
the next step is a terminal in a checkout of Hatch, so a page could only show
this command. It works with every credential.

## Reserved keyboard shortcuts: manifest only

An App reserves platform shortcut chords with `keyboard.reserve` in its source
manifest and changes them by deploying. `hatch app get` shows the live
deployment's chords under `manifest.keyboard.reserve`, and `hatch dashboard get
--json` those of each widget's App as `reservedShortcuts`. The Web UI reads both,
in React and in NSH. There is no separate command or Agent Tool.

## App-to-App access: manifest only

An App grants its backend access to other Apps' RPC methods, Data Tables,
tasks and webhook paths with `appAccess` in its source manifest, and changes
the grants by deploying. `hatch app get <id-or-slug> --json` shows the live
grants under `manifest.appAccess`, and `ops.appAccess` lists the Apps it
reaches (`outgoing`) and the Apps that reach it (`incoming`), each item marked
with whether the providing App's live deployment has it, the same overview the
manage page shows. Calls go through `/api/app/<id>/access/...`, which only an
App backend's signature opens; a user or Agent tests a target directly with
`hatch app invoke backend`, `hatch app task run` and the Data commands. There
is no separate command or Agent Tool.

## Device login approval: browser only

The `/cli/authorize` page approves a CLI or mobile device login for the
browser's signed-in account, so it is bound to that browser session and has no
CLI command: the CLI is the device asking to be approved. This includes
releasing the page's own claim before switching account
(`releaseDeviceClaim` in `src/server/device-claims.ts`), which acts only on the
claim the browser's account holds.

## Running Apps and their layout: browser window only

The Desk keeps several Apps running in one browser window (up to 12). Which
Apps run and in what order they were last shown live only in that page's
memory: after a reload only the App the URL opens and the one beside start
again. The window's
session storage (`src/components/desk/app-sessions.tsx`) keeps which App sits
beside the window in front and the route each App was left on, so after a
reload the App beside reopens and the others open where they were left.
Nothing reaches the server; like open tabs, this is the state of one browser
window.
It is a named CLI exception: the list and layout of running Apps are the
state of one shell window, like a browser's open tabs.
What an App opens to is covered elsewhere: its URL (`/app/<slug>#<route>`)
deep-links into it, and its dock pins (name and entry route) are `hatch pin`
commands. How long a minimised App keeps running before the Desk stops it is a
personal preference (Settings › Account), covered by `hatch preferences get`
(`backgroundAppMinutes`) and `hatch preferences set --background-app-minutes
<1-1440>` through `PreferenceService/GetDeskPreferences` and
`UpdateDeskPreferences`. Like the other preferences they accept every
credential; a Run reads and writes the preference of the user who sent its
prompt.

## App tasks: CLI only, no Agent Tool

`hatch app task list|run|runs|get-run|cancel|webhook-secret|rotate-webhook-secret`
calls `AppService/ListAppTasks`, `RunAppTask`, `ListAppTaskRuns`,
`GetAppTaskRun`, `CancelAppTaskRun`, `GetAppWebhookSecret` and
`RotateAppWebhookSecret`, which use the same
`src/server/apps/tasks/service.ts` service as the App's Tasks pages and the
Operations panel. Sessions, API keys and Run JWTs have the same
authority; a run started with a Run JWT records `agent` as its actor. No
operation is bound to a device or browser. The CLI covers every Web UI read
and action: task definitions with input schema, schedules and next run times,
webhook paths, queue and concurrency figures, run history with task and status
filters, the run inspector (steps, log, input, output, queue position), manual
runs and cancel. `run --wait` additionally waits for the result. The App's
shared webhook secret, which the Web UI shows on the task page and with the App
webhook, is printed at any time by `webhook-secret`, and by
`rotate-webhook-secret`, which mints a new one (it also replaces the App
webhook's secret); no other command or RPC answer carries it. No Agent Tool is
added.

## App AI settings: CLI only, no Agent Tool

`hatch app ai show|set-model|usage|defaults` calls `AppService/GetAppAi`,
`SetAppAiRoleModel`, `ListAppAiUsage`, `GetAppAiDefaults` and
`SetAppAiDefaults`, which use the same `src/server/apps/ai/settings.ts`
service as the AI section of the App manage page and the "Default models for
Apps" card in Settings → AI Providers. Sessions, API keys and Run JWTs have the same authority, and no
operation is bound to a device or browser. The CLI covers every Web UI read
and action: the declared roles with the effective model, picking or clearing
a role's model, setting or clearing the default chat and image models for
Apps, this month's totals, and the call history (the CLI pages through all of it with
`--cursor`; the UI shows the latest calls). The App's own AI calls go through
the signed App runtime endpoints `/api/app/<id>/ai/chat` and `/ai/image`
(`@hatch/app/ai`), not the public API. No Agent Tool is added.

## Native capability grants: CLI only, no Agent Tool

`hatch app native list|grant|revoke` calls `AppService/ListNativeGrants`,
`GrantNativeCapability` and `RevokeNativeCapability`, which use the same
`src/server/apps/native/grants.ts` service as the Native capabilities section
of the App manage page. Sessions, API keys and Run JWTs have the same
authority; a Run's grant is recorded under the platform Agent (`agent`). No
operation is bound to a device or browser. The CLI covers every Web UI read
and action: declared capabilities with their params and sensitivity, grant
state, grantor and time, granting (the UI grants every declared param value;
the CLI can also grant a subset with `--param` or none with `--no-params`) and
revoking. The second gate of sensitive capabilities, each device user's
consent, is kept on the device and changed only in the shell's settings: it is
bound to the device, so it has no CLI command. No Agent Tool is added.

## App actions: CLI only, no Agent Tool

`hatch app actions [<app>]` calls `AppService/ListAppActions`, the list the
clients read ([app-actions.md](app-actions.md)), with every field and paged.
There is no Web UI for it. Actions change only with a deployment, so there is
nothing to write; the capability is granted with `hatch app native grant`.
Running an action is bound to the device: it runs the App's own frontend code
in the client, which the platform has no copy of to run. What Shortcuts and
Siri show is the same list: on the iPhone, and on a Mac only from a build signed
with a developer certificate, which no published one is. Adding one to an
Android home screen, from the App's page in the client, is bound to the device
too: the launcher asks its user. The backend method a
handler calls is reached with `hatch app invoke backend`. No Agent Tool is
added.

## App widgets, menu bar item and Live Activities: CLI only, no Agent Tool

`hatch app glance widgets|menu-bar|activities|end` calls
`AppService/ListAppGlanceWidgets`, `ListMenuBarItems`,
`ListAppLiveActivities` and `EndAppLiveActivity`, which use the same
`src/server/glance/service.ts` service as the App runtime endpoints under
`/api/app/<id>/glance/` that the App's backend calls with
`@hatch/app/glance`. There is no Web UI for them yet; the CLI is the whole
operator surface: the stored widget layouts with their documents (while
the App may use widgets), the menu bar item with its document, the Live
Activities with state, content and times, both lists paged, and ending one. Sessions,
API keys and Run JWTs have the same authority, and ending needs no native
grant. No Agent Tool is added.

`ListMenuBarItems` without an App lists every App's item in one answer, for a
Mac that draws them all; the CLI reads one App's, with every field, and
`hatch app native list` tells when each was granted, which is their order.

Whether a Mac hides an App's menu bar item is kept on that Mac and changed
only there: it is bound to the device, so it has no RPC and no CLI command.
So is whether Hatch opens when the user logs in to that Mac
(`hatch.host.menuBar.*`, `docs/platform-ui-host.md`).

Two operations are named exceptions, bound to the caller's native login
session: `NotificationService/RegisterGlanceTokens` (the device's Live
Activity push-to-start and widget push tokens) and
`RegisterLiveActivityToken` (one activity's update token on the device).
Like `RegisterDevice`, they register the calling phone's own APNs tokens
beside its notification destination, which a CLI or a Run has none of, so
they have no CLI command. The CLI never prints device tokens.

## Known gaps

`AgentService` (model catalog, reading a chat's transcript, starting a chat)
and `WorkspaceService` (workspace navigation, Dashboard auto-refresh) still
accept only a native user session and have no `hatch` CLI commands; listing,
renaming and deleting chats (`agent session list|rename|delete`) are covered. Pending chat messages (the queue/steer
tray: send while a run works in either mode, edit, switch between queue and
steer, cancel, Send now, resume) belong to the same gap: like sending a
message, they are only `/api/agent/sessions/<id>/pending` HTTP routes for
the Web and mobile chat, and `AgentService/GetSession` returns the tray
read-only. Both routes take an optional `clientMessageId` that makes a
resend after a lost response return the first outcome
(`src/server/agent-message-receipts.ts`); a CLI send command must expose it
too, so an Agent can retry a send safely. Both are pending: add their CLI
commands and remove the session-only gate in `src/server/platform-api/router.ts`
together, so Run credentials gain the same authority. `AuthService.CreateHandoff`
stays session-only because it exchanges the caller's native login session for
a browser session.

The account's nickname, avatar, login sessions, password, API keys and passkeys
are covered (`hatch account …`), except adding a passkey, which needs a browser; a Run credential acts there for the user
who sent the prompt its run answers, as with `PreferenceService`.

The desk menu bar's "Runner offline" warning reads the same Agent Runner
status as `/settings/agent-runner` and `server agent-runner`. The
`runner_id` that the session header shows is returned by
`AgentService.GetSession`.

## The choice of web UI: browser-bound exception

Which web UI a browser shows (`?web-ui=`, [`web-ui.md`](web-ui.md)) is kept in
that browser alone, and the default is `HATCH_WEB_UI` (`nsh` when unset), part of the deployment.
Neither has a CLI command.
