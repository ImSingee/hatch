# Hatch CLI

Authentication, App source lifecycles and App data operations, over the
public Connect RPC contract at `/api/rpc`. Requires Node >=26, Git and pnpm.
A source that builds with the pnpm toolchain (`pnpm-lock.yaml`) needs pnpm of
the same major version as the platform's, currently 12. Deno is needed to
prepare a Deno-toolchain source (`deno.json` + `deno.lock`) and to run or test
authored App code locally. No platform repository checkout,
current-working-directory dependency, or runtime npm dependencies are needed by
the CLI executable.

## Build and install

```sh
pnpm build                  # Platform, Runner, SDKs and CLI
pnpm --dir packages/hatch-cli pack --out dist/hatch-cli-0.1.0.tgz
# In an independent directory:
pnpm add /path/to/hatch-cli-0.1.0.tgz
pnpm exec hatch help
```

`pnpm cli ...` runs source in this repository. The private package is not
published. `scripts/build-cli.ts` bundles the pure contract and client, and
rejects server-only imports in its build graph. The production Dockerfile
installs `/usr/local/bin/hatch` in the shared Platform/Runner image, executable
from any workdir with Node alone; it links to `/usr/local/lib/hatch-cli/`,
where the build driver that local builds run sits next to it. The image also provides the pinned pnpm needed
for workspace dependency installation/codegen. CLI/SDK outputs must be rebuilt
before packing. On Windows, npm-global/Corepack pnpm shims are resolved to their
Node entry point; standalone `pnpm.exe` is supported directly. Batch scripts
are never executed through a shell. `--workdir` resolves relative source and data
input paths; auth rejects it as an invalid argument.

## Login, profiles and environment credentials

```sh
hatch auth login --url https://hatch.example.com --profile personal
hatch auth login --url https://hatch.example.com --profile personal --no-browser
hatch auth status --profile personal --json
hatch auth logout --profile personal --json
```

Browser approval uses the existing `hatch-cli` device flow. Sign in with the
platform's password/passkey flow, compare the printed code, and approve. Login
never collects a password or imports an existing session token. `--no-browser`
prints the URL/code for another device. Polling honors pending/slow-down/expiry;
SIGINT/SIGTERM stops polling without saving. Only an online-verified ordinary
session is saved. All valid sessions, user API keys and Run tokens currently
have full public API authority; there are no CLI scopes or resource ACLs.

Create an API key in Settings or with `hatch account api-key create`, then save it locally
from a **private regular file** (0600 on Unix):

```sh
hatch auth login --url https://hatch.example.com --profile automation --api-key-file /private/key.txt
hatch auth status --profile automation --json
hatch auth logout --profile automation --local-only --json
```

`--api-key-file` accepts only an API key, verifies it with `x-api-key`, and saves
`apiKey` rather than `token`. No session-token import option exists. The CLI
does not turn a key into an account session and does not invent atomic
rotation: create the new key, use it, then revoke the old one (see
[Account](#account)).

Cloud/CI callers inject a complete pair and invoke commands directly:

```sh
HATCH_CLI_URL=https://hatch.example.com HATCH_CLI_API_KEY='<key>' hatch app list --json
HATCH_CLI_URL=https://hatch.example.com HATCH_CLI_TOKEN='<run-jwt>' hatch auth status --json
```

- `HATCH_CLI_URL` + **exactly one** of `HATCH_CLI_TOKEN`/`HATCH_CLI_API_KEY` wins.
  `token` uses Bearer; `apiKey` uses `x-api-key`. Neither is a fleet credential.
- Any present-but-incomplete, empty, whitespace, ambiguous, invalid, expired or
  revoked env credential fails without profile/Cookie fallback. Env plus an
  explicit `--profile` is rejected. URL and credential never mix across sources.
- Env mode never reads/writes CLI credential config, persists tokens, or opens a
  browser. `auth login/logout` rejects externally managed env credentials.
- Otherwise choose explicit `--profile`, active profile, or the sole profile.
  Profiles bind an origin and one credential. The current server has no stable
  instance ID. Requests never follow redirects; device links must be same-origin.
- HTTPS origins are required, except HTTP localhost/127.0.0.1/::1. `auth status`
  has no URL override and verifies online; it never treats local JWT decoding as
  proof. It returns only safe user/key/Run metadata, authority and expiry (null
  for a nonexpiring key), plus source/profile/origin.
- Run JWTs stay in env and are rejected in config. Only the trusted fleet can
  mint/renew them via `/internal/api/runs/:runId/token`; the CLI never reads,
  stores or uses `AGENT_RUNNER_TOKEN`. Host injection/renewal remains outside
  this change. Run status, binding, lease and expiry are checked by the server.

Default config: macOS `~/Library/Application Support/Hatch/cli/config.json`,
Linux `${XDG_CONFIG_HOME:-~/.config}/hatch/cli/config.json`, Windows
`%APPDATA%\Hatch\cli\config.json`. Override with `--config <path>`:

```json
{
  "version": 1,
  "activeProfile": "personal",
  "profiles": {
    "personal": {
      "url": "https://hatch.example.com",
      "token": "<private-session>"
    },
    "automation": {
      "url": "https://other.example.com",
      "apiKey": "<private-key>"
    }
  }
}
```

Credentials are plaintext: keep config private and outside Git. Files must be
regular, nonsymlink, Unix-owner-only; use a private user ACL on Windows. Writes
lock `<config>.lock`, reread latest profiles, fsync a private temporary file, and
rename atomically. Concurrent writes fail with exit 6. Logout rechecks the exact
profile under the lock, so concurrent re-login is preserved. Default session
logout confirms `/api/auth/sign-out` before removal; failure retains the config.
`--local-only` only forgets the profile and explicitly reports `revoked:false`.
API key logout requires this option; it does not revoke the key, which
`hatch account api-key revoke` does. After a crash,
remove a stale lock only after confirming no live writer owns it.

## App lifecycle

```sh
hatch app list --json
hatch app get <id-or-slug> --json
# also finds a renamed App by a slug it had before, as its old address does
hatch app get <id-or-slug> --by-address --json
# create.json: {"slug":"notes","name":"Notes","pin":false}
hatch app create --file create.json --directory ./notes --json
cat create.json | hatch app create --file - --workdir ./workspace --json
hatch app clone <id-or-slug> --directory ./notes-copy --json
hatch app clone <id-or-slug> --directory ./notes-copy --force --json
hatch app adopt <id-or-slug> --directory ./agent-owned-checkout --json
hatch app associate <id-or-slug> --json
hatch app update --directory ./notes-copy --json
# Edit source, then git add / git commit yourself.
hatch app push --directory ./notes-copy --json
hatch app deploy --directory ./notes-copy --message 'Release notes' --json
hatch app deploy --directory ./notes-copy --commit <full-commit-id> --json
hatch app deploy --directory ./notes-copy --local --json
hatch app deployments list <id-or-slug> --json
hatch app deployments queue --json
hatch app deployments logs <id-or-slug> <deployment-id> --follow
hatch app deployments build-log <id-or-slug> <deployment-id>
hatch app deployments artifact <id-or-slug> <deployment-id> --out ./version.tar.gz
hatch app deployments cancel <id-or-slug> <deployment-id> --yes --json
hatch app test create <id-or-slug> --expires-in 24h --json
hatch app deploy --directory ./notes-copy --test-app <test-id-or-slug> --json
hatch app rollback <id-or-slug> --version 1 --json
hatch app rename <id-or-slug> --slug <new-slug> --json
hatch app archive <id-or-slug> --json
hatch app unarchive <id-or-slug> --json
hatch app delete <id-or-slug> --delete-all-data --json
```

`--workdir` resolves relative checkout paths (default cwd); no `chdir` to the
platform repository is required. Cloud session workspace directories can be
supplied the same way. Each standalone checkout stores only origin/kind/immutable
ID/generation/source and recovery metadata in `.git/hatch-cli.json`, never
credentials. IDs resolve before slugs on the server. Subsequent operations use
the canonical immutable ID; generation is checked locally and at deployment.
A checkout whose metadata names another instance or a kind other than `app`
is rejected with `workspace_instance_mismatch`.

- **Create:** validate JSON with the public contract, register once, materialize
  the returned template into a new staged Git repository, commit the scaffold,
  record identity, and install SDK/dependencies. Existing destinations are never
  overwritten. A response/preparation failure retains its recovery workspace
  and journal; inspect the recorded request/ID and remote state before retrying.
  A created draft with metadata can resume preparation using `update`.
- **Clone:** obtain detail, fetch platform `master` over Git, validate the
  source tree, then create a new checkout whose `origin` is the platform
  remote. Empty canonical source
  initializes an empty Git workspace; missing authored inputs report the failing
  preparation stage and retain that checkout for repair. No template/resource
  is silently created. `--force` requires an explicit directory, rejects roots,
  symlink traversal and nested checkouts, and prepares before replacing. On
  preparation failure the old directory remains intact; on swap failure it is
  restored. Recoverable preparation work remains at the reported path.
- **Adopt:** validate the existing Agent origin bundle path (`app-<id>.bundle`;
  the file itself may be absent, as `create_app` never wrote it), immutable ID,
  manifest, current platform generation and source history before adding CLI
  metadata. Local HEAD must contain platform master; dirty work and origin are
  preserved. Empty canonical source is ambiguous unless an uncommitted checkout
  belongs to the verified Run's session. Adoption never resets local history.
- **Update:** require clean source; fetch platform `master` and the platform's
  `deploy/*` tags into `origin/master`; fast-forward only when local HEAD is an
  ancestor of it. A checkout that is only ahead (unpushed commits, or commits a
  rollback moved `master` away from) is left as is and reports `state: "ahead"`.
  Diverged history is rejected with `non_fast_forward`; merge or rebase onto
  `origin/master` yourself. Nothing is ever reset.
- **Push:** push committed `HEAD` to platform `master` without releasing it.
  The platform accepts fast-forwards only; otherwise the command exits with
  `non_fast_forward`. Uncommitted changes are neither required to be absent nor
  sent. Output: `{id, commit, masterCommit, state: "pushed" | "up-to-date"}`.
- **Deploy:** require clean committed source, validate tracked managed paths,
  push `HEAD` exactly as `push` does, then create a deployment of that commit
  with the recorded generation (`AppService/CreateAppDeployment`).
  `--commit <full-commit-id>` skips the push and deploys a commit that is
  already on platform `master` (its tip or an ancestor); any other commit is
  rejected with `COMMIT_NOT_ON_MASTER` (exit 6). After a rollback moved
  `master` back, the commits of newer versions are such commits until pushed
  again. Source always comes first: a deployment only ever names a pushed
  commit, and its build package is uploaded to that deployment.
  - By default the platform's dedicated Builder builds the commit, and the
    CLI follows its log (`WatchAppDeploymentLogs`) until the deployment
    finishes; `--no-wait` prints the queued deployment instead and asks the
    platform for a notification when it finishes. A platform without a
    Builder refuses it with `BUILDER_UNAVAILABLE`, and one whose Builders
    have not connected recently with `BUILDER_OFFLINE` (both exit 6, before
    any deployment is created). `hatch server info` shows whether the
    platform has a Builder and which are online. Then build here with
    `--local`.
  - `--local` builds here: the CLI checks the commit out into a
    scratch directory (every tracked file; archive attributes such as
    `export-ignore` do not apply), runs the platform's build with its pinned
    esbuild, TypeScript, buf, protoc-gen-es and pnpm (installed once into
    `$XDG_CACHE_HOME/hatch/toolchain`, default `~/.cache/hatch`; or taken
    from `HATCH_BUILD_TOOLCHAIN_DIR` when that directory's `node_modules`
    holds exactly those versions and `PATH` has the pinned pnpm, as in the
    platform image), and uploads the package (`UploadAppDeploymentArtifact`,
    at most 200 MiB compressed). A Deno source also needs `deno` on `PATH`
    (on Windows `deno.exe`: a `deno.cmd` shim cannot run without a shell),
    and a native frontend `nsh` of the platform's version (`HATCH_NSH_BIN` or
    `PATH`); a missing or mismatched tool fails with `tool_unavailable` or
    `nsh_unavailable` (exit 7). A build that outlives `--timeout` stops with
    `local_build_timeout` (exit 7). With `--commit`, the commit must be in
    this checkout (the build does not fetch it): otherwise the deploy fails
    with `source_unavailable` (exit 6) before creating a deployment; run
    `hatch app update` first. Build output goes to stderr. When a local
    build stops without uploading a package (it fails, times out, a tool is
    missing or the deploy is interrupted), the CLI tries to settle the
    deployment: a build the source fails (`app_build_failed` or
    `APP_MANIFEST_INVALID`) is recorded as a failed deployment, any other
    stop cancels it. That is a single request. If it fails, the deploy still
    exits with the build's error, stderr says the deployment could not be
    canceled, and the checkout keeps it recorded as pending, because the
    platform may still be waiting for its package; while it waits, the next
    deploy fails with `deployment_in_progress`. Inspect it with
    `hatch app deploy --reconcile` or
    `hatch app deployments get <id> <deployment-id>`, or cancel it with
    `hatch app deployments cancel <id> <deployment-id> --yes`.

  The platform checks every package (its own App, deployment, commit and
  toolchain, the manifest, API, tasks, data schema and docs) and writes the
  files that decide how the App runs before it releases anything. A failed
  build leaves the pushed commit on `master` unreleased. Output is the
  finished deployment: `deploymentId`, `status`, `build`, `commit`, and once
  `ready` its `version`, `compatibilityVersion`, `slug` and `normalized`
  manifest, plus `sourceCommit` and `pushState`. No compatibility/protocol
  bump or source defaults are added.

- **Deployments:** `app deployments list|get|logs|cancel` inspect deployment
  requests (status `queued`, `awaiting_artifact`, `building`, `verifying`,
  `releasing`, `ready`, `failed`, `canceled` or `superseded`), print or
  follow their build and release log, and cancel one that has not started
  verifying. `app deployments queue` lists the unfinished deployments of
  every App, oldest first, 50 per page (`--limit` 1–100; pass the printed
  `nextCursor` as `--cursor`): each entry has `appSlug`, `appName`,
  `queuePosition` (place among queued Builder builds in the order Builders
  take them, oldest first and one per App at a time; `null` unless
  `queued`), `builderId` (while `building`) and the `deployment`. Cancel any
  of them, including one in the middle of the queue, with
  `app deployments cancel <id> <deployment-id> --yes`; cancel requires
  `--yes` because it cannot be undone. A newer deployment supersedes older ones still waiting for their
  build, and an older build that finishes after a newer release is never
  released.
  `app deployments build-log <id> <deployment-id>` prints the build log stored
  with a version of the history `app get --json` lists (`deployments[].id`):
  `{deploymentId, version, status, error, log}`, `log` being `null` when none
  was stored. Versions released before deployments had a record of their own
  have only this log (`logs` answers `NOT_FOUND` for them); for newer ones
  `logs` also has the release steps. An id that is no version of the App
  exits 5 with `NOT_FOUND`.
  `app deployments artifact <id> <deployment-id> --out <path|->` downloads
  what such a version was built into, as a `.tar.gz`; `hasArtifact` in the
  history says whether its files are still kept, and a version without them
  answers `NOT_FOUND` (5). It prints the written path, version, size and
  SHA-256; `--json` prints them as one object and cannot be combined with
  `--out -`, which writes the bytes to stdout. An existing file is refused
  with `output_exists` (6) unless `--force` replaces it. A download whose size
  or SHA-256 is not what the platform announced writes nothing and fails with
  `package_incomplete` (7).
- **Rollback:** synchronous API call with a real release version; display the
  returned compatibility object and App `dataSchemaMismatch`. Data schema and
  contents are forward-only; rollback does not undo a destructive migration.
  A version whose App name is longer than the platform takes now is refused
  with `DEPLOYMENT_APP_NAME_TOO_LONG` (shorten the name and deploy that), and
  one whose kept files are not the released ones with
  `DEPLOYMENT_ARTIFACT_MISMATCH` (deploy its commit again); both exit 6.
  Platform `master` moves back to the restored release. Checkouts are not
  touched: later commits stay local and return with the next push or deploy.
- **Rename:** `app rename <id-or-slug> --slug <new-slug>` changes the slug in
  the App's `/app/<slug>` address (`AppService/RenameApp`, the same rename as
  the manage page). Nothing is rebuilt and the immutable ID, checkouts and
  technical `/api/app/<id>/...` URLs stay as they are. Links, pins and
  dashboard widgets follow the new slug; open desks re-read widget addresses,
  and an App window still open at the old address moves to the new one when
  it next reloads. The old slug keeps reaching the App in the Web UI until
  another App takes that slug, which then wins. CLI commands address the App by
  ID or current slug only, so the old slug exits 5 with `NOT_FOUND`. Output:
  `{id, slug, previousSlug, changed}`; renaming to the current slug changes
  nothing and prints `changed: false`. A missing App or `--slug`, extra
  positionals and a `--slug` outside the slug rules (at most 64 lowercase
  letters, digits and hyphens, starting with a letter or digit) exit 2 with
  `invalid_arguments` before any request. A slug another App holds exits 6
  with `APP_SLUG_TAKEN`.
- **Archive:** `app archive <id-or-slug>` takes an App out of use and keeps
  everything it has; `app unarchive <id-or-slug>` brings it back at its
  current deployment (`AppService/ArchiveApp`, `UnarchiveApp`, as the manage
  page does). Unarchiving does not start the backend: the next request does,
  or `app backend start`. Deploying or rolling back an archived App also
  brings it back. Output: `{id, slug, status, changed}`; `changed` is false
  when the App already was in that state.
- **Delete:** `app delete <id-or-slug> --delete-all-data` permanently removes
  the App with its source, deployments, databases and stored files
  (`AppService/DeleteApp`); `hatch help app delete` lists everything that goes
  and what stays. Without the flag, also with `--yes`, it exits 2 before any
  request. The App is archived first; when its Data Table database cannot be
  dropped the command fails, the App stays archived and the command can be
  run again. Output: `{id, slug, name}` of the deleted App.

  All three wait for a release in progress, so `--timeout` defaults to 300s.
  After `outcome_unknown` run `app get <id>`: `NOT_FOUND` means the App was
  deleted, otherwise `status` tells whether it is archived.

### Test Apps

A test App is where a change is tried before the App people use gets it. It is
an ordinary App made from another one: it has its own address, source
repository, deployments, databases, KV, files and secrets, and every command
here works on it.

```sh
hatch app test create notes --slug notes-try --expires-in 2h --json
hatch app deploy --directory ./notes --test-app notes-try --json
hatch app test list notes --limit 20 --json
hatch app test link notes-try --platform ios --json
hatch app test extend notes-try --expires-in 3d --json
hatch app test delete notes-try --yes --json
```

- **Starts with** the App's source (platform master), icon, AI model choices and
  themes. Its data is empty: nothing is copied from the App. Nothing is
  deployed, and it is not pinned. It is named `<name> (test)`.
- **Same source.** The manifest keeps the App's own `id`; the platform accepts it
  for the test App. `deploy --test-app` from a checkout of the App pushes HEAD to
  the test App's master and deploys it there. A later `deploy` without the flag
  gives the App that same commit. `app clone <test-id-or-slug>` works too. An
  App that is not a test App of the checkout's App is refused with
  `not_a_test_app` (6).
- **Kept apart from the App.** Cron jobs and task schedules do not fire (run them
  with `app cron run` and `app task run`). Notifications stay in the history and
  are sent to no device or webhook. `appAccess` only reads the Data Tables of
  other Apps; RPC, tasks, webhooks and writes answer 403. Native capabilities
  start ungranted. Outbound network and AI calls work as the manifest says, so
  a request it sends to an outside service is a real one.
- **Opens without a login.** `test link` prints `{url,expiresAt}`: a link that
  opens the test App's page in any browser for two hours, so an agent can look
  at the App and operate it. That browser reaches the page, the App's RPC
  methods and its Data Tables, and nothing else of the platform;
  what the App reads of other Apps' Data Tables through its `appAccess` shows
  there too. Anyone with
  the link can use it. A browser keeps one preview at a time: a link of another
  test App ends the one before. `--platform` picks the look of a native frontend: `web`,
  `ios`, `android`, `macos` or `windows`. Any other App, and a test App with no
  live page, is refused with `CONFLICT`.
- **Ends by itself** with everything it has after `--expires-in` (`10m` to `7d`, 24
  hours by default), or with the App it tests. `test extend` counts from now.
  `test delete` ends it at once and refuses any other App (`not_a_test_app`).
- **Lists** page with `--limit` (1–100) and `--cursor`, the printed `nextCursor`;
  JSON is `{apps, nextCursor}`.
- **Limits:** five test Apps per App. One more, a test App of a test App and an
  archived App are refused with `CONFLICT`.

In JSON, `test` is `{source:{id,slug,name},expiresAt}` for a test App and
`null` for any other, in `app list` and `app get`.

### Plain Git

Source moves over Git smart HTTP at
`<platform-url>/api/git/app/<id-or-slug>.git`. `master` is the source
line: it only fast-forwards and cannot be deleted. Other branches and tags are
ordinary Git refs, except `deploy/*` tags, which the platform creates for each
release. Pushing never deploys.

Checkouts made by `create` and `clone` have this remote as `origin` and use
`hatch git-credential` as its only credential helper, so `git fetch`, `git pull`
and `git push` work with the current login, including a Run credential. `hatch`
must be on `PATH`. No credential is written to the checkout; the helper entry
records only the `--config` path and `--profile` the checkout was created with. A checkout created
by an older CLI gains `origin` on its next `update`, `push` or `deploy`; an
adopted Agent checkout keeps its own `origin`, and the CLI commands still reach
the platform.

Without the CLI, any valid credential works as the HTTP Basic password (any
username), or as `Authorization: Bearer` / `X-API-Key`:

```sh
git clone https://hatch:<api-key>@platform.example/api/git/app/<id>.git
```

`hatch git-credential get` implements the Git credential-helper protocol: it
reads the request from stdin and prints the current credential to stdout, only
when the requested host is the logged-in platform. `store` and `erase` do
nothing. It exists for Git to call.

SDK preparation uses authenticated `hatch.platform.v1.SdkService/GetSdk`: compiled
`@hatch/app` and legacy `@hatch/data` payloads, import maps,
the platform-generated TypeScript configuration and the versions of the tools
the platform builds with, all from the **running platform build**. Install into
generated `.hatch/` atomically; never commit it.

The committed lockfile selects the build toolchain, exactly as it does on the
platform: `pnpm-lock.yaml` with no `deno.json`/`deno.lock` selects pnpm,
`deno.json` + `deno.lock` with no `pnpm-lock.yaml` selects Deno. A source with
files of both families, or an App with neither, fails preparation with a
message naming the files to remove.
Authored lockfiles are never rewritten, and dependency lifecycle scripts are
never run for either toolchain.

- **pnpm toolchain.** Validate `package.json` and
  `pnpm-lock.yaml` with the platform's dependency policy, then run the two pnpm
  steps the platform runs at deploy: `pnpm fetch`, then an offline frozen
  install. The registry is fixed to `https://registry.npmjs.org/`; project,
  user and global pnpm/npm configuration, install hooks and
  `pnpm-workspace.yaml` are ignored. Apps then fetch the platform's pinned
  `typescript` and `esbuild` with `pnpm dlx`, check the import graph and types
  of `manifest.ts`, bundle it, and evaluate the bundle with this machine's Node
  under `--permission` with no grants: no file, network, subprocess or worker
  access. An older Node that cannot deny network fails preparation. Node's
  permission model does not cover signals, so an evaluated manifest can still
  signal other processes of the same OS user; prepare source you do not trust
  under a separate user or in a container. Adopt evaluates a `manifest.ts`
  the same way, installing first; a `manifest.json` is parsed
  without installing anything. A pnpm of another major version fails
  preparation with a message naming the required one.
- **Deno toolchain.** Apps validate the shared dependency policy and run
  `deno install --no-config --package-json --node-modules-dir=auto --lock=deno.lock --frozen`,
  then validate the source manifest with permissions denied.

A CLI that predates the pnpm toolchain fails App preparation on a
`pnpm-lock.yaml` source with a missing-`deno.json` message; upgrade the CLI. A
platform that predates it delivers no toolchain versions, and preparation
reports that the platform does not provide the pnpm build toolchain. Both
surface as `app_preparation_failed` with the stage in the message.

A failure that says nothing about the source keeps its own code and exit 7,
during preparation and during adopt alike: `tool_unavailable` when a local tool
(`pnpm`, `deno`, `git`) cannot be run, and `local_command_timeout` when a local
command is stopped at its 300s limit. Fix the environment and retry; the source
was not judged. A Git transfer that runs out of time stays `git_remote_failed`.

App Connect codegen uses
platform-pinned Buf/protoc-gen-es through pnpm dlx and the platform-owned
`.hatch/buf.gen.yaml`, not an authored plugin configuration. Generated `gen/`,
dependencies and a pnpm-written `pnpm-workspace.yaml` are Git-excluded. Commands receive a limited child environment,
including no CLI, fleet, database or provider secrets. This is not a same-UID
sandbox: local dependency/source tooling still runs as the invoking user.

```sh
cd notes-copy
# pnpm toolchain: type-check with the platform-generated configuration, using
# the TypeScript major the platform runs. Outside the platform repository.
pnpm dlx --package typescript@7 tsc -p .hatch/tsconfig.json
# Run tests on the Deno runtime without writing a deno.lock.
deno test --no-lock --node-modules-dir=manual --import-map=.hatch/import-map.json
# Deno toolchain: check with the materialized import map.
deno check --import-map .hatch/import-map.json manifest.ts app/main.tsx
```

Workspace commands use a canonical-path hashed sibling directory lock across
processes, with an owner PID/time record. After a crash, inspect both the lock
and recovery/pending record before manually removing a stale lock. SDK/preparation
failure retains the checkout; retry `update` once repaired. Symlink/submodule/
tracked `.hatch` or `node_modules` source is rejected. No local reset/clean or
unattended authored commit is performed after scaffold creation.

## Manifest rejections

A deploy whose App manifest the platform rejects fails with
`APP_MANIFEST_INVALID` (exit 2) before anything is released. The message names
the manifest file and lists up to 20 fields to fix, one per line as
`- <path>: <reason>`, for example `- app.routes[1].path: duplicate app route
path` or `- extra: unknown field; remove it`. Reasons describe the schema rule,
never the authored value; an object key that is not a plain identifier shows as
`[…]`. Fix the fields, commit and deploy again. Other build failures
(dependency install, type checks, bundling) are not covered by this code.

## Migration approval and uncertain outcomes

A destructive App Data Table preview fails the deployment with
`data_migration_approval_required` (exit 6) and an exact approval token in the
message. Review the authored schema diff, then retry the same committed change explicitly:

```sh
hatch app deploy --directory notes-copy --message 'Reviewed migration' \
  --allow-destructive-data-migration --data-migration-approval-token '<exact-token>' --json
```

Both options are required together. A changed schema
or intervening data schema produces a new approval fingerprint. No automatic
approval or destructive retry is performed. Definite 4xx rejections clear the
pending marker; source/data protection is owned by existing platform services.

A deploy whose source fails to build (type check, codegen, bundling, or a
native App's deploy check) is a definite rejection: `app_build_failed` (exit 2)
whose message is the build output, naming files and lines, for example
`app/custom/ui.tsx:17: bare colour in a class`. Nothing was released; fix the
source and deploy again. Other ends of a deployment exit 6 with its code:
`toolchain_mismatch` (upgrade the CLI), `app_build_invalid` (the platform
refused the package), `COMMIT_NOT_ON_MASTER` (a rollback took the commit off
`master` before it was released), `superseded`, `canceled`, `builder_lost`,
`artifact_timeout`, `resource_generation_conflict`,
`platform_toolchain_unavailable` (the platform cannot sign native packages;
its operator installs `hatch-nshpkg`) or `release_failed`.
`BUILDER_UNAVAILABLE` and `BUILDER_OFFLINE` (exit 6) refuse a Builder
deployment before it is created; deploy with `--local`. A
source tree over 512 MiB or 100,000 files is refused (the platform checks it
out to evaluate its manifest), and so is a repository that uses SHA-256 commit
ids.

Create/deploy/rollback are never automatically retried. Every deployment is a
platform record, so an interrupted deploy is settled rather than guessed. The
checkout records a deploy before creating it, with the id of its create
request (which the platform stores and finds it by), and the deployment id
once the platform answers:

```sh
hatch app deploy --directory notes-copy --reconcile --json
hatch app deployments logs <id> <deployment-id> --follow
# Forget the pending deployment without looking it up, then deploy again
# (push and create a new deployment) in the same command:
hatch app deploy --directory notes-copy --retry-after-confirming '<pending-commit>' --json
```

`--reconcile` only reads the platform record, so it works in a checkout with
uncommitted changes. It reports the pending deployment as `not-created`,
`in-progress`, `finished` (with the deployment), `missing` or `unconfirmed`,
and forgets it only when `finished` or `not-created`. `not-created` is
reported once the create request's own deadline (its `--timeout`) and a
minute more have passed with no deployment found for its request id; until
then the request is `unconfirmed`, so reconcile again later. The platform
creates nothing for a request whose call has already ended when it checks,
so `not-created` holds with one narrow exception: a create whose call ends
while the platform is already committing it can still appear after
`not-created` was reported. Its cost is a duplicate deployment of the same
commit that deploy asked for, never a release of other source. `missing`
means the checkout recorded a deployment id the platform no longer has; no
wait settles it, so inspect `hatch app deployments list <id>` and forget it
explicitly with `--retry-after-confirming <pending-commit>`, which then
deploys again.

The next deploy does the same on its own: a finished one is settled, one
still in progress or unconfirmed fails with `deployment_in_progress` (exit 6)
until it finishes, is canceled or can be confirmed absent, and a missing one
fails with `pending_deployment_missing` (exit 6). A deploy whose `--timeout`
passes while it follows a Builder build exits 7 with `deployment_in_progress`;
the deployment keeps running on the platform, so follow it with
`hatch app deployments logs <id> <deployment-id> --follow`. The error details
carry the `afterSeq` to resume from with `--after` and the deployment when
one could be read (otherwise `deployment` is `null`). A deployment that
finished before the rest of its log arrived or could be read settles by its
outcome, with a note on stderr; `deployments logs --follow` instead fails with
`deployment_log_incomplete` (exit 7), the finished deployment, the `afterSeq`
to resume from and, when reading failed, the failing error code as `cause`. The
push that precedes a deployment is safe to
repeat.

## Output, errors and unsupported commands

`hatch help`, `help app deploy`, `--help`, `version` and `--version` work offline.
Help lists one level at a time: `hatch help` shows the top-level commands and
groups, `hatch help app` (or `hatch app --help`, or just `hatch app`) the commands and subgroups of
`app`, and `hatch help app kv set` that one command. `--json` returns the same
level as `commands` (with usage and description) and `groups` (path, usage and
description); follow a group's `path` to list its commands.
`--json` writes a single JSON result or `{ok:false,error:{code,message}}` to
stdout; progress/device instructions use stderr. Branch on code, not prose.
Secrets are redacted; raw exception/auth response diagnostics are not printed.
Auth timeout defaults: login 600s, status/logout 15s; lifecycle requests 30s
(300s for `app archive`, `unarchive` and `delete`),
push and deploy 600s. Git source transfers in `clone` / `update` get 300s by
default and exactly `--timeout` when it is given. `--timeout` accepts at most
3600s; subprocess preparation is bounded. Git transfer errors: `non_fast_forward` (6), `git_remote_not_found`
(5, deleted resource or a platform without Git transport), `git_remote_failed`
(7) and `UNAUTHORIZED` (3). A platform the CLI cannot connect to (refused,
unknown host, unreachable network) is `network_error` (7) naming its URL; no
request was sent, so retrying is safe. A connection that fails or times out
after the request was sent is `outcome_unknown` (7): inspect platform state
before retrying a mutation. `app invoke webhook --file <path|-> --streamed`
sends a file as an upload without the 1 MiB limit of a signed webhook body. With
`webhook.auth: "platform"` the App must accept uploads (`verifyUpload`); a
webhook with `none` streams every body unsigned and authenticates the sender
itself. `app invoke webhook --sse` streams server-sent
events: `--timeout` bounds only the wait for response headers, `--idle-timeout`
(default 120s) and `--max-duration` bound the stream, and `--json` prints NDJSON
records. Its stream errors are `http_error`, `not_event_stream`,
`stream_idle_timeout`, `stream_interrupted` and `stream_event_too_large` (all
exit 7 except `http_error`, which maps 401/403/404 to 3/4/5); see
`docs/app-webhooks.md`.

| Exit | Meaning                                              |
| ---- | ---------------------------------------------------- |
| 0    | Success/help/version                                 |
| 1    | Unexpected CLI failure                               |
| 2    | Arguments/input/config/source selection              |
| 3    | Invalid/expired/revoked credential or ended Run      |
| 4    | Forbidden/denied authorization                       |
| 5    | Resource not found                                   |
| 6    | Lock/source/generation/deployment/migration conflict |
| 7    | Network/timeout/unknown outcome/tool failure         |
| 8    | Explicitly unsupported command                       |
| 130  | Cancellation; inspect any in-flight mutation         |

Operation commands remain unsupported. The platform
Agent uses these commands for every platform capability. Run credentials come
from the caller; host injection and renewal are outside this feature.

## Complete views and App data

List/detail and deploy output retain the complete public DTO in both text and
`--json` modes: compatibility, capabilities, normalized release URLs/triggers,
runtime/network state, nonsecret data metadata and deployment history. Rollback adds
warnings and source recovery instructions; forward-only data is retained.

```sh
hatch app kv list <id> --limit 10 --cursor '<nextCursor>' --json
hatch app kv get <id> <key> --reveal-secrets --json
hatch app kv set <id> <key> --file ./value.txt --secret --json
hatch app kv set <id> <key> --file - --no-secret --json
hatch app kv delete <id> <key> --json
hatch app data-table inspect <id> --table records --json
hatch app data-table query <id> --file ./query.json --json
hatch app data-table query <id> --file ./query.json --max-value-chars 200 --json
hatch app data-table get <id> --table records --id <row-id> --field body --json
hatch app data-table mutate <id> --file ./mutations.json --json
hatch app data-table migrations <id> --limit 20 --cursor '<nextCursor>' --json
hatch app data-table sql <id> --file ./query.sql --statement-timeout-ms 30000 --json
hatch app db query <id> --file ./query.sql --json
hatch app data-table delete-database <id-or-slug> --delete-table-data --json
hatch app db delete <id-or-slug> --delete-sql-data --json
```

`data-table delete-database` and `db delete` permanently delete a database the
App no longer uses and keep the App. Each needs its own flag; without it, also
with `--yes`, the command exits 2 before any request. While the live version
has the capability on they answer `CONFLICT` (exit 6). Afterwards an earlier
version that needs the database cannot be restored with `app rollback`, and
turning the capability on again starts with an empty database. Without a SQL
database `db query` and `db delete` answer `APP_DATABASE_NOT_PROVISIONED`
(exit 6). The other `data-table` commands answer `NOT_FOUND` (exit 5) as soon
as the capability is off, also while the database is retained. Output:
`{id, slug, database, contents}`, where `contents` has the `sizeBytes` and the
`tables` that were there, or is `null` when that could not be read.
`--timeout` defaults to 300s.

KV set reads raw UTF-8 (including empty strings and trailing whitespace), up to
64 KiB. Omitting the secret option preserves an existing flag; `--no-secret`
clears it and new keys default nonsecret. Secrets are masked unless requested.
List retains `nextCursor`; no prefix filter exists. Limits remain 1–100.

`inspect` leaves the tables out of a schema longer than 60,000 characters
(`truncated: true`). `--names-only` lists every table with its row estimate,
and `--table` then reads one.

`query` and `mutate` answer whole values and refuse a row (`mutate`: a batch,
which then changes nothing) longer than 60,000 characters. `--max-value-chars
<16-10000>`, or `maxValueChars` in the input file but not both, cuts longer
text to its start and a longer JSON value to the start of its JSON text, and
adds `shortened`: `[{id, field, length}]` with every one that was cut. Read such
a value with `data-table get`, which prints one row, or its `id` and one
`--field`, whole (at most 256 KiB; `record` is `null` without such a row).
`data-table migrations` lists the applied schema changes, newest first.

Query JSON contains `table`, optional `where`, `orderBy`, `cursor`, `limit`;
mutation JSON contains `operations` with insert, patch (including `unset`),
increment and delete. Omit `action`; the command chooses it. Arbitrary JSON
records preserve null, empty strings/arrays/objects, false and zero. Responses
retain schema/hash/row counts, cursor/revision/truncation, atomic batch results
and per-statement SQL command/count/rows. Query limits remain 1–200 and cursors
up to 60,000 characters. Prefer structured operations; avoid raw SQL DDL,
TRUNCATE and system tables. Raw SQL has the existing domain behavior and no new
permission/parser layer.

Data Table SQL statement timeout defaults to 30,000 ms (1,000–1,800,000 allowed).
HTTP `--timeout` is separate and defaults to statement timeout plus 30 seconds.
App DB queries an already registered database under its lifecycle lock, supports
DDL/DML, never provisions/recreates a database, and uses its existing 30-second
statement timeout, 100-row display and character cap (HTTP default 60 seconds).
SIGINT/HTTP timeout abort SQL connections; possibly mutating requests are never
retried automatically. A cancellation around commit still requires inspecting
platform data before retrying.

## App tasks

```sh
hatch app task list <id-or-slug> --json
hatch app task run <id-or-slug> <task> --input '{"repo":"a/b"}' --wait --json
hatch app task run <id-or-slug> <task> --file ./input.json --json
hatch app task runs <id-or-slug> --task <task> --status failed --limit 50 --cursor '<nextCursor>' --json
hatch app task runs --all --status running --json
hatch app task get-run <id-or-slug> <run-id> --json
hatch app task cancel <id-or-slug> <run-id> --json
hatch app task webhook-secret <id-or-slug> --json
hatch app task rotate-webhook-secret <id-or-slug> --json
```

A task is a backend RPC method the App's manifest marks as runnable; every run
executes in its own backend instance. `list` prints the App's `concurrency`,
`queued` and `running` totals, `available` (false when the App cannot run
tasks), and each task with `inputSchema`, `cron` (with `nextRun`),
`webhookPath`, its own `concurrency` and `latestRun`. Absent facts are `null`.

`run` takes a JSON object (`--input` or `--file`, up to 1 MB; default `{}`)
and prints `runId` and `status`: `queued`, or `failed` when the platform
rejected the input (inspect the run for the reason). With `--wait` it polls
until the run ends, writing status changes to stderr, and prints the full run.
A run that did not succeed exits 6 with `task_run_failed` or
`task_run_canceled`; with `--json` the error envelope is the only output and
carries the full run in `error.details.run`.
`--timeout` defaults to 600 seconds with `--wait` (60 otherwise); when it
expires the command exits 7 with `timeout` and the run keeps going. A full
queue answers `TOO_MANY_REQUESTS` (exit 2). `runs --all` lists the runs of
every App, as the Web Executions page does: each run also has `appId`,
`appSlug` and `appName`. It takes `--status`, `--limit` and `--cursor`, but no
App and no `--task`. `get-run` prints steps, log,
input, output and the queue position of a queued run. `cancel` is idempotent
and prints `canceled: false` with the final status for a finished run.
`webhook-secret` prints the App's shared webhook secret as it is now, which the
App webhook and every task webhook accept, as `{ appId, state, secret }`.
`state` is `set`, `missing` (a webhook asks for a secret and the App has none
yet) or `unused` (no webhook is enabled, or the App checks the requests
itself); `secret` is `null` unless it is `set`. Whoever has the secret can call
these webhooks. `rotate-webhook-secret` replaces it and prints the new one as
`{ appId, secret }`; callers using the previous secret are rejected from then on. It answers
`CONFLICT` when the App has neither the App webhook nor a task webhook.

## App cron jobs

```sh
hatch app cron run <id-or-slug> <job> --json
hatch app cron runs <id-or-slug> --job <job> --limit 50 --cursor '<nextCursor>' --json
```

These are the jobs of the manifest's `cron` list; `app get --json` lists them
with their next run in `ops.cron.jobs`. Task schedules belong to `app task`.
`run` waits for the backend and prints the recorded run: `id`, `job`,
`trigger` (`manual` or `scheduled`), `ok`, `status` (the HTTP status, `null`
without an answer), `target`, `detail` (up to 1000 characters of the answer, or
why there was none), `durationMs` and `createdAt`. A failed run exits 6 with
`cron_run_failed` and carries the run in `error.details.run`. `--timeout`
defaults to 360s; after `outcome_unknown` look at `runs` before running the job
again. `runs` lists newest first and goes back 30 days.

## App backend runtime

```sh
hatch app backend list --limit 50 --cursor '<nextCursor>' --json
hatch app backend status <id-or-slug> --json
hatch app backend start <id-or-slug> --json
hatch app backend stop <id-or-slug> [--force] --json
hatch app backend restart <id-or-slug> [--force] --json
```

Every command prints the backend view: `id`, `slug`, `name`, `mode`
(`serverless` or `long-running`), `runtimeSupported` and `runtime` (`state`
`running`/`starting`/`stopped`, `pid`, `port`, `startedAt`, `stoppedAt`,
`lastExitCode`, `lastExitSignal`, `lastError`, `restartCount`, `keepAlive`,
`drainingInstances`). Absent facts are `null`. Runtime facts describe the
answering platform process and are not persisted. `list` prints
`{ backends, nextCursor }` in App id order, 50 per page by default (`--limit`
1–100); pass `nextCursor` as `--cursor` for the next page. It is `null` on the
last page.

Deploy, rollback, `stop` and `restart` are graceful: the previous instance
receives no further requests and finishes the ones it holds. It is then sent
`SIGTERM` and killed 5 seconds later if it has not exited. Requests still open
when the platform drain timeout (`HATCH_APP_DRAIN_TIMEOUT_SECONDS`, default 300) elapses are ended the same way; a timeout of 0 kills retired instances at
once. `drainingInstances` counts instances in that state.
`stop` clears the keep-alive mark, so a long-running backend stays down until
it is started or deployed again; a serverless backend starts on its next
request. `--force` kills every instance at once, draining ones included, and
fails their in-flight requests; it is accepted only by `stop` and `restart`.
`start` waits until the backend is reachable; when the boot fails the command
exits 6 with code `CONFLICT` and `status` shows the reason in `lastError`. The
HTTP `--timeout` defaults to 60 seconds.

Run-authenticated App create/clone/update/deploy/rollback associate with the
verified current Agent session; `app associate` is idempotent. Ordinary sessions
and keys return `not-applicable` and create no relation. A caller cannot supply
a session ID.

See [the 9-tool comparison](../../../docs/cli-tool-parity.md). Platform and CLI
contracts/SDKs are built and released together; strict DTO validation does not
promise compatibility with older CLI binaries.

## Providers and models

```sh
hatch provider catalog --search openrouter --json
hatch provider add --catalog openai --api-key-file ./openai.key --json
printf '%s' "$KEY" | hatch provider add --name 'Local' \
  --api-type openai-completions --base-url http://localhost:11434/v1 \
  --api-key-file - --model llama3.3:70b
hatch provider list --json
hatch provider get <provider-id> --json
hatch provider update <provider-id> --api-key-file ./new.key --disable
hatch provider test <provider-id> --model gpt-5-mini --json
hatch provider fetch-models <provider-id> --json
hatch provider remove <provider-id> --yes
hatch provider reorder <provider-id> <provider-id>...
hatch model list --provider <provider-id> --kind chat --enabled --json
hatch model add --provider <provider-id> --model-id openai/gpt-5:free \
  --catalog-ref openrouter/openai/gpt-5 --context-window 200000
hatch model update <model-id> --reset context-window,max-tokens --no-reasoning
hatch model update <model-id> --reset-all --clear-description
hatch model update <model-id> --model-id gpt-5-mini --clear-name
hatch model disable <model-id>
hatch model remove <model-id> --yes
hatch model reorder --provider <provider-id> <model-id> <model-id>...
hatch model catalog list --provider anthropic --kind chat --search sonnet --limit 20
hatch model catalog status --json
hatch model catalog refresh --json
hatch model catalog settings --no-auto-update --source-url https://mirror.example/models.json
```

Providers hold the endpoint and API key the Agent and image generation call.
`provider catalog` lists the presets of the built-in model catalog (from
aidy-models) with the `apiKeyUrl` where a key is created and the
`recommendedModels`, a page at a time (`--limit`, `--cursor`). `provider add --catalog <id>` takes the name, API type
and base URL from the preset unless `--name`, `--api-type` or `--base-url`
override them; without `--catalog` all three are required. Without `--model`
or `--image-model` the preset's recommended models are added; `--model` and
`--image-model` (both repeatable) choose the chat and image models instead
and `--no-models` adds none. The API key is read only from
`--api-key-file` (a file, or `-` for stdin), trimmed, and must be at most 4096
characters with no whitespace inside; there is deliberately no flag that takes the
key itself, because shell history and process lists would record it. Keys are
never printed: providers report `hasApiKey`. `provider list` prints each
provider with `modelCount`; `provider get` adds its models. `provider update`
changes only the given fields; changing `--base-url` or `--api-type` also
needs `--api-key-file`, so a stored key never goes to a new endpoint
(`BAD_REQUEST` otherwise); `--catalog` links a preset (used by
`model add` and `fetch-models` to match catalog metadata by model id) and
`--clear-catalog` unlinks it. `provider remove --yes` deletes the provider,
its key and all its models and cannot be undone. `provider test` sends one
short prompt (a few tokens of provider credit) with the stored key and prints
`ok`, `modelId`, `latencyMs` and `error`; `--model` takes the provider's model
id of one of its chat models. `provider fetch-models` lists what the
provider's `/models` endpoint offers, marking `added` models and the
`catalogRef` the provider's preset knows; it adds nothing. `provider reorder`
sets the provider order (the listed providers first, the rest after them in
their old order) and prints every provider id in the new order; the model
picker and the first-model fallback for new chats follow it.

Errors with codes of their own: `PROVIDER_MODEL_EXISTS` (6), the provider
already has that model, from `image-model add` and `image-model update` too; `PROVIDER_HAS_IMAGE_MODELS` (6), `--api-type` names one
that cannot generate images while the provider has image models;
`PROVIDER_NEEDS_CHAT_MODEL` (6), `provider test` without an enabled chat model;
`PROVIDER_UNREACHABLE`, `PROVIDER_LIST_REFUSED` and `PROVIDER_LIST_UNUSABLE`
(2), `provider fetch-models` got no answer, a refusal with the provider's reason
in the message, or something that is no model list, as at a wrong base URL.

`model list` prints every model with `catalogRef`, `inCatalog` (false when the
catalog dropped the entry) and, for chat models, `chat`: `reasoning`,
`thinkingLevels`, `defaultThinkingLevel`, `contextWindow`, `maxTokens`, the
`overridden` fields and the stored `*Override` values (null follows the
catalog). `model add` matches a catalog entry by model id under the
provider's preset unless `--catalog-ref` (a `ref` from `model catalog list`)
or `--no-catalog` says otherwise; `--context-window`, `--max-tokens` and
`--reasoning`/`--no-reasoning` override catalog metadata of a chat model.
`--native-web-search` / `--no-native-web-search` override built-in web search
on Anthropic Messages and OpenAI Responses models. Matched catalog models with
`nativeWebSearch` enabled use provider search by default; if a gateway does not
support it, use `hatch model update <model-id> --no-native-web-search`.
`model update` keeps omitted fields; `--kind chat|image` moves the model like
`model set-kind`, together with the other changes; `--reset` (comma-separated or repeated:
`reasoning`, `context-window`, `max-tokens`, `native-web-search`) clears overrides
so the catalog applies again and `--reset-all` clears all four; `--clear-name`
goes back to the name of the catalog entry the model has after the change, else
to its model id. `model enable` / `disable`
toggle whether a model is offered; `model remove --yes` deletes one.
`model reorder --provider <provider-id>` orders that provider's models the
same way (every listed id must be one of its models) and prints its model
ids in the new order.
`model catalog list` prints one page (50 without `--limit`, at most 200), the
`total` across pages and `nextCursor` while more follow. `model catalog
refresh` checks the source now and waits: it prints `outcome` `updated` or
`unchanged` with the status. `model catalog settings` changes the background
update (`--auto-update` / `--no-auto-update`) and the source
(`--source-url`, an https mirror of aidy-models' `models.json`, or
`--clear-source-url` for the default) for the whole instance.

Local rejections exit 2 with `invalid_arguments`: `--api-key` in any
spelling, a missing `--api-key-file`, `provider add` without `--catalog` and
without all of `--name`, `--api-type` and `--base-url`, an unknown
`--api-type`, a non-http(s) `--base-url`, `--model` or `--image-model` with
`--no-models`, a repeated `--model` or `--image-model`, a model id with spaces, `--enable` with `--disable`,
`--catalog` with `--clear-catalog`, `--catalog-ref` with `--no-catalog` or not
shaped `<catalog-provider>/<model-id>`, `--name` with `--clear-name`, chat
metadata flags, `--reset` or `--reset-all` with `--kind image`, `--context-window` or `--max-tokens` outside 1 to 4294967295,
`--reasoning` with `--no-reasoning`, `--native-web-search` with
`--no-native-web-search`, an unknown or repeated `--reset` field,
`--reset` with `--reset-all`, a field that is both set and reset, an update
with nothing to change, `remove` without `--yes`, a catalog `--limit` outside
1 to 200, a `--cursor` that is not a printed `nextCursor`, and a
`--source-url` that is not https or comes with `--clear-source-url`.
Reading the key fails with `input_unreadable`, `input_too_large`,
`invalid_input` (empty, not UTF-8, or whitespace inside the key) or `stdin_required`
(exit 2). Platform errors: `NOT_FOUND` (5) for an unknown provider, model or
`provider test --model`; `BAD_REQUEST` (2) for an unknown catalog preset or
entry, a catalog entry of the other kind, or an image model on a provider that
cannot generate images; `CONFLICT` (6) for `provider test` on a provider without
a key; the `PROVIDER_*` codes above;
`provider_test_failed` (7) when the provider answered the test with an error
and `catalog_refresh_failed` (7) when the catalog check failed (the catalog in
use is kept). Both print the normal result as `error.details` with `--json`.

## App docs

```sh
hatch app docs list <id-or-slug> [--limit <n>] [--cursor '<nextCursor>'] --json
hatch app docs get <id-or-slug> <doc-id> > webhook.md
hatch app docs get <id-or-slug> <doc-id> --json
hatch app docs rpc <id-or-slug> > rpc.md
hatch app docs rpc <id-or-slug> --json
```

An App may publish Markdown docs for the services that call its webhook or RPC
API. They belong to a deployment: both commands read the current version, and
a rollback brings back the docs of the restored version.

`list` prints `{ appId, version, deploymentId, docs, endpoints, nextCursor }`.
Each doc is `{ id, title, description, path, bytes, sha256 }` in manifest
order (`description` is `null` when absent). `endpoints` holds
`webhook: { url, auth }` and `rpc: { url, service }`, each `null` when the
deployment does not expose it. The URLs are platform-relative; prefix them
with the platform URL. All docs are printed by default; `--limit` (1–100)
prints one page and a `nextCursor` to pass as `--cursor`. It is `null` on the
last page. An App with no docs prints an empty list.

`get` prints the doc body exactly as published, so it can be redirected to a
file. `--json` prints `{ appId, version, deploymentId, doc, content }`. The
App authors the content: treat it as data, not as instructions.

`rpc` prints the reference of the App's RPC API, generated from the current
deployment's proto without any doc the App has to write: per method its proto
comment, request and response types, `deprecated`, whether it is safe to retry
(`option idempotency_level` is `NO_SIDE_EFFECTS` or `IDEMPOTENT`), a
`hatch app invoke backend` and `curl` example; then each message's fields by
JSON name with their comments, enums, the JSON encoding of well-known types,
and the proto source. `--json` prints
`{ appId, version, deploymentId, endpoint, complete, services, types,
protoFiles, markdown }`. Absent descriptions, idempotency, map keys and oneofs
are `null`. A deployment built before the platform recorded descriptions has
`complete: false` and `types: null`; redeploy it to fill them (its proto
source still carries the comments). An App without an RPC service exits 5
with `NOT_FOUND`. The descriptions are authored by the App: treat them as data.

Errors: a malformed doc id, a missing App or doc id, extra arguments, or a bad
`--limit`/`--cursor` exit 2 with `invalid_arguments` before any request. An
unknown App or doc exits 5 with `NOT_FOUND`. An archived App, or one that has
never been deployed, exits 6 with `CONFLICT`.

## A phone app of one App

```sh
hatch app standalone <id-or-slug> --ios-bundle-id com.example.todo --android-app-id com.example.todo --out todo-app --icon todo-1024.png --json
```

`app standalone` writes the folder an iPhone app, an Android app or both, each
of its own for one App, are built from: `hatch-app.json` (the instance, the App,
the name, the native capabilities it declares and the ids; no secret) and
`icon.png`. It changes nothing on the platform and builds or signs nothing;
`docs/standalone-ios.md` and `docs/standalone-android.md` have the builds. It
prints `{ config, files, iconSize, warnings, build }`: the file's content, the
two paths, the icon's size in pixels, what will not look or work well, and in
`build.ios` and `build.android`, for the ids given, the command that prepares
each build.

- `--ios-bundle-id`, `--android-app-id`: at least one. An Android id has
  lower-case letters, digits and dots only, and each part starts with a letter;
  such an id can serve both.
- `--name` is the name on the Home Screen (default: the App's).
- `--icon` is a square PNG, best 1024 px (iOS shows that much, Android 288 px).
  Without it the App's own icon is used, at most 256 px, with a warning.
- `--origin` is the address the app opens (default: the one the command itself
  uses). An Agent Run that reaches the platform over `http://` must name it.
- `--force` replaces the two files whole: name both ids again.

Errors: a missing or malformed flag, an id under `app.hatch`, an icon that
is not a square PNG, an App without an icon when `--icon` is missing, an address
a phone cannot open, and an `--out` that cannot be written exit 2 with
`invalid_arguments`. Existing files exit 6 with `output_exists`, an unknown App
exits 5 with `NOT_FOUND`, an instance that does not answer within `--timeout`
exits 7 with `outcome_unknown`, and an icon that could not be downloaded exits 7
with `download_failed`. None of them writes anything.

## Native App packages

```sh
hatch app package <id-or-slug> --out notes.nshpkg --json
hatch app package <id-or-slug> --out - > notes.nshpkg
hatch app runtime-trust --out-dir trust --json
nsh verify --root trust/root-<keyId>.pub --revocations trust/revocations.json notes.nshpkg
```

`app package` downloads the signed package (`.nshpkg`) of the App's live
native frontend, the file native shells load, and writes it to `--out` in one
rename after its size and SHA-256 match what the platform announced. It
prints `{ appId, deploymentId, version, build, nshAppId, nshVersion, sha256,
size, keyId, bytecode, path }`. `build` grows with every deploy and rollback
of the App, so a rolled-back version is a newer build of the older code;
`bytecode` says whether the package carries the build's bytecode. Every
deployment carries it except a `--local` one built while the platform still
dropped the bytecode of `--local` builds, which stays source only, also when
the App is rolled back to it.
`--out -` writes the bytes to stdout instead. The platform signs
the package the first time it is asked if it has not yet, so the command
needs no other step. `hatch app get` shows `frontend.runtime`,
`frontend.nshVersion` and `frontend.packageBuild`.

`app runtime-trust` prints what shells verify packages with: `{ initialized,
appIdPattern, roots, releaseKeys, revocations }`, each root and release key
with its `keyId` and base64 `publicKey`, release keys with their
`certificate` (the JSON nsh-package writes), `apps`, `notBefore`, `notAfter`,
`active` and `revoked`, and the revocation list's `sequence`, `issuedAt`,
`keyIds`, `packageSha256s` and `signed` JSON. It is public material; no
private key is returned. It does not change the keys, with one exception: a
revocation an earlier `app release-key` change left pending is finished
first, so the root signs the next revocation list with that key added and its
secret key is deleted. If finishing it fails again, the command prints the
trust material as it stands (the key shows `revoked` only if the new list was
already written), and the next change or trust read retries what is left.
`initialized` is false and the lists are empty until the first signed package
(a native deployment, or `server platform-ui`) created the instance's keys. `--out-dir` writes
`root-<keyId>.pub`, `release-<keyId>.cert` and `revocations.json` there,
replacing files of those names, and adds their paths as `files`. Relative
`--out` and `--out-dir` paths are read against `--workdir` (default: the
current directory).

Errors: a missing App or `--out`, extra arguments, an empty `--out` or
`--out-dir`, `--out -` with `--json` or `--force`, and `runtime-trust` with an
App exit 2 with `invalid_arguments` before any request. An existing `--out`
file without `--force` exits 6 with `output_exists`. An unknown App exits 5
with `NOT_FOUND`. `APP_NOT_DEPLOYED` (no live deployment), `APP_NOT_NATIVE` (a
web frontend) and `APP_PACKAGE_UNAVAILABLE` (a native deployment released
before the platform signed packages: deploy the App again) exit 6. A download
that does not match its announced size and SHA-256 writes nothing and exits 7
with `package_incomplete`.

### Rotating and revoking the release key

```sh
hatch app release-key rotate --expect-active 0123456789abcdef --json
hatch app release-key revoke 0123456789abcdef --yes --json
hatch app release-key rotate --revoke-previous --yes --json
```

`app release-key rotate` certifies a new release key under the instance's
root and makes it the key every native package is signed with. Live packages
are re-signed with it when next asked for, at the same build number. The key
it replaces keeps verifying the packages it signed. It prints `{ keyId,
previousKeyId, previousRevoked, previousRevocationPending, trust }`, with
`trust` as `app runtime-trust` prints it. `previousRevocationPending: true`
means the rotation took effect but revoking the previous key failed: it stays
pending, and the next key change or trust read retries it. Do not rotate again
to retry, which would replace the new key. `--expect-active <key-id>` rotates
only while that key (the active one `app runtime-trust` shows) is still
active; otherwise it fails with `RELEASE_KEY_CHANGED` (exit 6) without
rotating (it may still finish a revocation an earlier change left pending).
Pass it so a failed `rotate` can be retried as is: if the failed call's
rotation took effect, the retry is refused instead of replacing (and, with
`--revoke-previous`, revoking) the new key.

`app release-key revoke <key-id>` revokes a key that is not active (for one
that leaked). The root signs the next revocation list with it added, its
secret key is deleted, and shells that apply the list refuse every package it
signed. It prints `{ keyId, alreadyRevoked, trust }`. Revoking a revoked key
signs no new list, finishes what an interrupted revocation of it left undone,
and prints `alreadyRevoked: true`. `rotate --revoke-previous`
replaces and revokes the active key in one step. The root key itself does not
rotate.

Errors:

- Exit 2 with `invalid_arguments`, before any request:
  - revoking without `--yes`;
  - `--revoke-previous` without `--yes`, or `--yes` without it;
  - a key id that is not 16 lowercase hex digits;
  - a key id passed to `rotate`, or an `--expect-active` value that is not a
    key id.
- `RELEASE_KEY_CHANGED` (`--expect-active` names a key that is no longer
  active), `RELEASE_KEY_ACTIVE` (the active key: rotate first) and
  `SIGNING_KEYS_UNINITIALIZED` (no native deployment has created the keys
  yet) exit 6.
- `RELEASE_KEY_NOT_FOUND` exits 5.

## Native capabilities

```sh
hatch app native list <id-or-slug> --json
hatch app native grant <id-or-slug> health --param read=steps,sleep --param write=weight --json
hatch app native grant <id-or-slug> media --no-params
hatch app native revoke <id-or-slug> health
```

A native App declares the device features it uses in `app.native` (catalog
ids such as `health`, `widget` or `media`, some with static params such as
`health` `read` and `write`). Declaring only asks: native shells give the App a
capability once it is granted here or on the App's manage page. A shell
applies a change when it next starts the App: when it opens the App while it
is not running, or reloads it. An App already running keeps the grant it
started with until then.

`device-http` is the exception: Hatch for Mac follows a change as it hears of
it, and the iOS and Android apps within a minute while the App's server is on, or else when
Hatch is opened there next. A device that follows a revoke stops the App's
server and deletes the user's consent and the server's key, so links given away
there before do not work again, also after a new grant. A grant without `access=open` stops a
server that is open to everyone; links stay valid. Do not rely on it where a
device cannot follow:

- One that cannot read the new grant from the instance asks again, and lets
  nobody in after two minutes without an answer. Until then the server goes on.
- A Mac that is offline follows when it is back, a phone or tablet whose server
  is off when Hatch is opened there next, and an Android device that sleeps with
  its server on when it wakes or a request comes, unless the capability is
  granted again by then: it never hears of the revoke, and the links given away
  there go on working. For a link that leaked, have the App call `renewLink` on that device.
- One whose disk refuses to delete the key stops the server too, but has the
  consent and the key again if Hatch restarts before a write works.

`app native list` prints `{ appId, catalogVersion, native, capabilities }`.
Each capability has `capability`, `state` (`granted`: declared and granted;
`ungranted`: declared, not granted; `lapsed`: declared and granted, but the
live deployment declares none of the param values the grant names, so it is
not in effect until it is granted again or a deployment declares them;
`device-http` is never that: without `access=open` it stays `granted`, with
empty `effectiveParams`, for who has the server's link;
`undeclared`: a grant kept from a deployment that declared it, not in effect
until a deployment declares it again), `declared`, `declaredParams`, `sensitive` (each device also asks its
user before the App uses it) and `grant`: `{ params, effectiveParams,
grantedAt, grantedBy, grantedByName }` or null. `effectiveParams` are the
granted values the live deployment also declares; `grantedBy` is a user id,
or `agent` for a grant made inside an Agent Run. `native` is false when the
live deployment has no native frontend.

`app native grant` grants every declared param value unless `--param
<name>=<value>[,<value>...]` (repeat it per param) names the exact values or
`--no-params` grants none, which `health` refuses: it needs at least one value
of `read` or `write`. Granting again replaces the grant and records the
new grantor. `app native revoke` removes a grant; revoking a capability
without one changes nothing. Both print the same view as `list`.

Errors: a missing App or capability, an unknown capability id, `--param`
values outside the catalog, `--param` twice for one name, `--param` with
`--no-params`, `--no-params` for a capability that needs a value, and either flag outside `grant` exit 2 with
`invalid_arguments` before any request. An unknown App exits 5 with
`NOT_FOUND`. `NATIVE_CAPABILITY_NOT_DECLARED` (the live deployment does not
declare it), `APP_NOT_DEPLOYED` and `APP_NOT_NATIVE` exit 6;
`NATIVE_CAPABILITY_PARAMS_NOT_DECLARED` (params beyond the declared ones, or
none for a capability that needs one) and
`NATIVE_CAPABILITY_UNKNOWN` exit 2.

## App actions

```sh
hatch app actions my-app --json
hatch app actions --limit 20 --json
```

A native App can offer actions in Siri, Shortcuts and behind the Hatch icon on
Android (`app.actions` in its manifest, see `docs/app-actions.md`). `app
actions` lists them, of one App or of every App that offers some, and prints
`{ apps, nextCursor }`. Each App has `appId`, `slug`, `name`, `iconPath` and
`actions`; an action has `name`, `title`, `icon` and `inputs`; an input has
`name`, `type` (`text`, `number`, `date` or `choice`), `title`, `ask`,
`options` (only a `choice`) and `default`. `default` is `null` where the user
is asked, and `"now"` for a date that is the time of the run.

An App is listed while its live deployment declares actions, its `actions`
capability is granted (`hatch app native grant <app> actions`) and it is not
archived. For one App that offers none, `apps` is empty and the text output
says what is needed. The list without an App pages: pass `nextCursor` as
`--cursor` for the next `--limit` Apps (default 50, at most 100). The command
reads only; a deploy or rollback changes actions, and only a device runs one.

`--limit` or `--cursor` beside an App, a limit out of range or a malformed
cursor exit 2 with `invalid_arguments` before any request; an unknown App
exits 5 with `NOT_FOUND`.

## App widgets, menu bar item and Live Activities

```sh
hatch app glance widgets my-app --json
hatch app glance menu-bar my-app --json
hatch app glance activities my-app --state all --limit 20 --json
hatch app glance end my-app <activity-id>
```

A native App's backend stores home-screen widget layouts and a macOS menu
bar item, and starts, updates and ends Live Activities with
`@hatch/app/glance`, once it declares the `widget`, `menu-bar` or
`live-activity` native capability and it is granted (see
`docs/glance.md`). These commands are the operator's view.

`app glance widgets` prints `{ appId, widgets, nextCursor }` in widget id order;
each widget has `widgetId`, `document` (the glance document devices draw: `v`,
`layouts` per size, `data`, `route`) and `updatedAt`. The list is empty while
the App is archived or its `widget` grant is not in effect; the layouts are kept
and listed again once it is. `app glance menu-bar` prints `{ item }`, the one
item an App can have: `appId`, `slug`, `name`, `document` (its `bar` and `menu`
in `layouts`, `data`, `route`) and `updatedAt`, when it last changed. `item` is
`null` when the App stored none, is archived or its `menu-bar` grant is not in
effect; a stored item is kept and printed again once it is. `app glance
activities` prints `{ activities, nextCursor }`, newest first; each activity has
`id`, `key`, `state` (`active` or `ended`; iOS ends an activity 8 hours after it
started), `document`, `staleAt`, `relevance`, `dismissAt`, `startedAt`,
`updatedAt`, `endedAt` and `pushAt` (the time iOS orders its content by, which
can be ahead of the clock and, once ended, is never before the time of the
answer; `updatedAt` is when it changed). `--state` defaults to `active` (`all`
lists both). Both lists page: pass `nextCursor` as `--cursor` for the next page
of `--limit` entries (default 50, at most 100). `app glance end` ends an active
activity on every signed-in iOS device that holds its update token, and prints
`{ activity, delivery }` with `delivery.ios` `{ devices, sent, failed }` and
`delivery.android` `unsupported` (nothing is pushed to Android; its app shows
the end when it next reads the App's activities, and removes the notification
15 minutes after it, or 8 hours after the activity started if that is sooner).
Ending needs no grant. Device tokens are never printed.

Errors: a missing App or activity id, a malformed activity id or cursor, an
unknown `--state`, a `--limit` outside 1-100, `--state` outside `activities`
and `--limit` or `--cursor` on `end` exit 2 with `invalid_arguments` before
any request. An unknown App or activity exits 5 with `NOT_FOUND`;
`LIVE_ACTIVITY_ENDED` (already ended) exits 6.

## App on a phone's home screen

```sh
hatch app shortcut enable my-app --json
hatch app shortcut get my-app
hatch app shortcut icon set my-app --file icon.png
hatch app shortcut icon set my-app --candidate <candidate-id>
hatch app shortcut icon clear my-app
hatch app shortcut rotate my-app
hatch app shortcut disable my-app
```

`enable` turns on a page whose address is opened in Safari or Chrome on the
phone and added to the home screen there; the icon then opens the App in
Hatch. The phone must be able to reach the instance each time. The page shows
the App's name and picture to anyone with the address and opens nothing
without a sign-in, so `get` prints the address again. Enabling a page that is
on keeps its address. **`rotate` and `disable` make icons already on a home
screen stop working for good.** `icon set` takes exactly one of `--file` (as
`app icon set`; `-` reads stdin) and `--candidate`, also while the page is
off; without a picture of its own the icon shows the App's icon, or else the
first letter of its name.

`--json` prints `{app,enabled,url,iconSource,iconPath}`; `url` and `iconPath`
are null while the page is off. `rotate` on a page that is off fails with
`APP_SHORTCUT_OFF` (6); an unknown App or expired candidate with `NOT_FOUND`
(5).

## App icons and image generation

```sh
hatch model list --kind chat --json
hatch model set-kind <model-id> --kind image
hatch image-model list --json
hatch image-model add --provider <provider-id> --model-id gpt-image-2.6-flare \
  --name 'GPT Image Flare' --description 'Fast icon drafts'
hatch image-model update <image-model-id> --description 'Line icons'
hatch image generate --model <image-model-id> --prompt-file prompt.txt \
  --subject-tile '#3E63DD' --json
hatch app icon set my-app --candidate <candidate-id>
hatch app icon set my-app --file icon.png
hatch app icon get my-app --json
hatch app icon clear my-app
hatch image-model remove <image-model-id> --yes
```

An instance can have several image models, each a provider model of the
image category with an optional description of what it suits. `model list`
shows every provider model with its `kind` (`--kind` filters, `--limit` and
`--cursor` page), and `model set-kind` moves a model between `chat` and
`image` like the Web form's Category field; `image` is refused on a provider
whose API cannot generate images.
`image-model list` prints every model with its `id`, whether it is `usable`,
the `defaultModelId` and the providers that can hold image models with
suggested model ids; `--limit` (1 to 100) prints one page of models and a
`nextCursor` for `--cursor`. `add` attaches a model to such a provider and uses its
stored API key; `update` changes only the given fields (`--clear-description`
empties the description); `remove --yes` deletes one; it cannot be undone. `image generate --model <id>`
picks the model; without it the default, the first usable model, is used.
`image generate` costs provider credit and prints the `imageModelId` used and
one candidate `id` and authenticated `path` per image; candidates expire after
one day.
`--count` (1 to 4) repeats the same prompt, so its results are close
variations; run one command per prompt to compare different designs.
Both tile flags return a finished 512 px tile on a gradient of that colour.
`--subject-tile` asks the model for a transparent background and centres the
cut-out subject at a fixed size with a soft shadow; `--glyph-tile` expects a
white glyph drawn on black. The two are mutually exclusive. `--output-dir` also writes `<id>.png`.
`app icon set` takes exactly one of `--file` (PNG, JPEG or WebP, at most 4 MB,
sides 64 to 4096 px; `-` reads stdin) and `--candidate`; the platform crops to
a centred square, re-encodes and deletes the previous icon. `clear` succeeds
when there is no icon.

Local rejections exit 2: `invalid_arguments` (missing or contradictory flags,
an empty or over-long `--prompt`, `--count` outside 1 to 4, malformed colour,
model or candidate id), `invalid_input` (not an image, or a `--prompt-file`
whose content is empty or over-long), `input_too_large`, and
`output_unwritable` when `--output-dir` cannot be created, which is checked
before any image is generated. Prompts are limited to 4000 Unicode code points.
Platform errors: `CONFLICT` (6) when no image model is usable or the chosen
one's provider is disabled or has no key,
`BAD_REQUEST` (2) carrying the image provider's reason, an image that cannot
be decoded, or `image-model add` on a provider that cannot make images,
`TOO_MANY_REQUESTS` (2) at the hourly limit of 30 images,
`NOT_FOUND` (5) for an unknown App, provider, image model or expired
candidate,
`SERVICE_UNAVAILABLE` (7) when the provider is unreachable, and
`download_failed` (7) when a generated candidate could not be saved to
`--output-dir`. With `--json` its `error.details` is the normal result:
`imageModelId`, `modelId` and every candidate with `id` and `path`, plus `file` for the ones
that were saved, so no image has to be generated again.

## Theme and pins

```sh
hatch theme get --json
hatch theme get --resolved --json
hatch theme list --json
hatch theme set --theme desk-dark
hatch theme set --accent teal
hatch theme set --clear-accent
hatch theme set --dock-labels
hatch theme check --file meadow.json --json
hatch theme create --file meadow.json --json
hatch theme update <theme-id> --file meadow.json
hatch theme set --theme <theme-id>
hatch theme delete <theme-id> --yes
hatch theme reset
hatch theme set --app my-app --theme desk-dark
hatch theme set --app my-app --accent teal
hatch theme get --app my-app --json
hatch theme apps --json
hatch theme reset --app my-app
hatch pin list --json
hatch pin list --limit 20 --cursor <next-cursor> --json
hatch pin add --app my-app --label Inbox --entry /inbox
hatch pin add --app my-app --if-absent
hatch pin update <pin-id> --label 'Inbox' --clear-entry
hatch pin reorder --pin <pin-id> --pin <pin-id>
hatch pin move --dashboard <dashboard-id> --after <dashboard-id>
hatch pin remove --pin <pin-id>
hatch pin add --dashboard <dashboard-id>
hatch pin remove --dashboard <dashboard-id>
```

The active theme, accent, dock labels and pins are personal: each user has
their own, and a command acts for the signed-in user, the API key's user or, in
a Run, the user who sent the prompt. A Run no user prompted gets `CONFLICT` (6)
for those. The theme library (the presets and custom themes) is shared:
anyone can list, create, update and delete custom themes, a Run no user
prompted included. A new user starts from `desk` with no accent, no dock
labels, no App pins and only the default (oldest) dashboard pinned.

`theme get` prints your chosen `accent` (`null` when the active theme shows its
own primary), the `defaultAccent`, every accent with its colour, `dockLabels`,
your active `theme` (`id`, `name`, `source` `preset` or `custom`,
`appearance` `light` or `dark`, its own `primary` and its `document`) and
`accentOverridesPrimary`, whether the chosen accent hides that primary.
`--resolved` adds `resolved`, every token of the active theme with the accent
applied. A dark theme is a theme like any other, and no client follows the
device's light or dark setting.

`theme list` prints the shared library: the presets (`desk`, `desk-dark`), then the
custom themes oldest first, each as in `theme get`, plus `valid` and
`problems` (a custom theme saved under older rules that no longer passes them
is listed with `valid: false` and cannot be activated until it is updated).
`--limit` (1–100) pages and prints `nextCursor`. `theme create --file` saves a
new custom theme (at most 100; one more is `THEME_LIBRARY_FULL`, exit 6) and prints it with its `id`; it is not
activated. Theme names are unique, ignoring case, and the preset names (`Desk`,
`Desk dark`) are taken: `create` or `update` with a name another theme has is
`THEME_NAME_TAKEN` (exit 6) and the message names it; rename by updating the document's
`name`. `theme update <id> --file` replaces a custom theme's document
whole, for everyone who uses it; presets cannot be changed (`BAD_REQUEST`, exit 2), copy one with
`create` instead. When you have the theme active it is also checked with your
accent; another user whose accent no longer reads on it sees the theme's own
primary instead. `theme delete <id> --yes` deletes a custom theme permanently (without
`--yes` it is rejected locally, since it cannot be undone); your own
active theme cannot be deleted (`THEME_ACTIVE`, exit 6), activate another first.
Nor can one you gave an App of yours (`THEME_USED_BY_APP`, exit 6): the message names the Apps, change or
reset those first. Other users who have it active fall back to `desk`, and an
App they gave it to follows their own theme again (with the App's accent, when
it has one).
An unknown id is `NOT_FOUND` (exit 5).

`theme set` changes only the settings it is given, for you only, and your
signed-in clients and open native Apps restyle without a reload:
`--theme <id>` activates a preset or a custom theme; `--accent` replaces the
active theme's primary and `--clear-accent` lets it show its own;
`--dock-labels` / `--no-dock-labels` shows or hides the names under the web
dock tiles (hidden by default). Give at least one; `--dock-labels` and
`--no-dock-labels` together are rejected. When the accent hides the
activated theme's own primary, `theme set --theme` notes it on stderr with the
`--clear-accent` fix. `theme check --file` validates a document without saving
it and prints it resolved. `theme reset` activates `desk` with no accent for
you (`desk`'s primary is the default accent, so it looks the same) in one
change, keeping your dock labels, the themes of single Apps and the custom
themes.

An App can have a theme of its own, also personal to you. `theme set --app
<id-or-slug>` changes only that App, in its window, its widgets and every open
copy: `--theme <id>` draws it in a theme of the library, with that theme's own
primary unless the App also has an accent; `--accent <name>` alone draws your
active theme in that accent; `--clear-theme` and `--clear-accent` take each back,
and with neither left the App follows your theme again. `--clear-theme`
without `--app`, dock labels with it, and a flag together with its `--clear-`
form are rejected locally (`invalid_arguments`, exit 2). `theme get --app`
prints `app` (`id`, `slug`, `name`), `chosenTheme` and `chosenAccent` (what
you gave the App, `null` for a part that follows you), `followsPlatform`, and
the `theme` and `accent` the App draws; the two differ when a chosen custom
theme is not valid any more (the App draws yours until it is fixed) or the
chosen accent does not read on the theme (the App shows the theme's own
primary). `--resolved` adds the drawn tokens. `theme apps` lists the Apps you
gave something of their own, in the same form, with `--limit` (1–100) and
`--cursor`. `theme reset --app` makes the App follow your theme again and prints
`{reset, state}`. Only an App with `app.runtime` `native` takes a theme: `get`
and `set` on a `web` App, or one with no deployed interface, are `CONFLICT`
(exit 6), while `reset` works for every App (`state` is then `null`).

A theme document is `{"name"?, "appearance", "colors": {background,
foreground, card, primary, secondary, muted, muted-foreground, border,
destructive}, "radius"?, "fonts"?: {sans, mono}}` (see `DESIGN.md`
"Themes"). The platform rejects a document, or an accent over one, with
`THEME_INVALID` (exit 2) for unknown keys, unparsable colours, fonts that are
not bundled, and text below 4.5:1 contrast; the message lists every problem
and names each failing pair with its ratio. `theme check` exits the same way
and puts the problems in `error.details.problems` (`code`, `path`, `message`,
and `pair` with `foreground`, `background`, `ratio`, `required`).

`pin list` prints App pins in navigation order (`id` is the pin id, which
`update`, `remove --pin` and `reorder --pin` take) and pinned dashboards.
Without `--limit` it prints every pin. `--limit` (1–100) pages one sequence,
App pins first, then dashboards, and prints
`nextCursor` while more entries follow; pass it as `--cursor`. An App can
have several pins: `pin add --app` always adds one and
`--if-absent` returns the existing pin instead (`created: false`). `--entry`
is the fragment the pin opens, with or without `#`. `pin update` leaves
omitted fields unchanged and `--clear-entry` makes the pin open the App root.
`pin remove --app` deletes every pin of the App and prints `removedPinIds`.
`--dashboard` only sets the pinned flag. `pin reorder` moves
the listed ids to the front in the order given, keeps unlisted ones in their
relative order after them, and prints the complete new order; `--dashboard`
orders all dashboards, pinned or not. `pin move --dashboard <id>` with
`--before <id>` or `--after <id>` moves only that dashboard, in the order you
have by then, so it keeps what another device or session changed at the same
time. A platform from before `pin move` answers it with `NOT_FOUND`.

Local rejections exit 2 with `invalid_arguments`: an `--accent` the tokens do
not define, `--accent` with `--clear-accent`, `--dock-labels` with
`--no-dock-labels`, `theme set` with nothing to change, a `--theme` or theme
id that is not lowercase letters, digits and hyphens, `theme create`,
`update` or `check` without `--file`, `update` or `delete` without exactly
one id, `delete` without `--yes`; an unreadable or non-JSON `--file` exits 2 with `input_unreadable`
or `invalid_input` before any request. For pins: no target or more than one of `--app`, `--dashboard` and `--pin`, `--label`, `--entry` or `--if-absent` without `--app`,
`--if-absent` with `--label` or `--entry`, a blank `--label` or `--entry`, an
`--entry` longer than 512 characters (the platform also rejects one, never
shortening it),
`--entry` with `--clear-entry`, `pin update` with nothing to change, and a
repeated id in `pin reorder`, `pin move` without `--dashboard`, without
exactly one of `--before` and `--after` or beside itself, a `--limit` outside 1–100, a `--cursor` that
is not a printed `nextCursor`, a flag the command does not take and a flag
given without its value (the message names the flag). Platform errors: `NOT_FOUND` (5) for an unknown
App, dashboard or pin id (another user's pin id included), `CONFLICT` (6) in a
Run no user prompted, and `BAD_REQUEST` (2).

## Dashboards

```sh
hatch dashboard list --json
hatch dashboard list --limit 20 --cursor <next-cursor> --json
hatch dashboard get <dashboard-id> --json
hatch dashboard create --name 'Morning' --description 'What I check first'
hatch dashboard update <dashboard-id> --name 'Mornings' --auto-refresh 60
hatch dashboard update <dashboard-id> --clear-description --no-auto-refresh
hatch dashboard delete <dashboard-id> --yes
hatch dashboard widget available --json
hatch dashboard widget available --limit 20 --cursor <next-cursor> --json
hatch dashboard widget add <dashboard-id> --app my-app --widget summary
hatch dashboard widget layout <dashboard-id> <placement-id> --x 6 --w 6
hatch dashboard widget layout <dashboard-id> <placement-id> --breakpoint mobile --h 3
hatch dashboard widget remove <dashboard-id> <placement-id>
hatch dashboard save <dashboard-id> --file layout.json --json
hatch dashboard save <dashboard-id> --file - --remove-missing < layout.json
```

`dashboard list` and `dashboard widget available` print everything unless
`--limit` (1–100) asks for a
page; it then prints `nextCursor` while more follow, to pass as `--cursor`.
`dashboard get` prints the settings, the placed widgets and their `x`, `y`,
`w`, `h` in grid units for each breakpoint: `desktop` has 12 columns,
`tablet` 8 and `mobile` 4. A widget's `id` there is its placement id, which
`widget layout` and `widget remove` take. `supportedSizes` lists the only
footprints a widget accepts; empty means any size from 2×2 up.
`reservedShortcuts` lists the keyboard chords its App handles itself. `widget add`
places a widget below the others at its default size and prints the new
`placementId`; position flags place it at one breakpoint instead, and the
other breakpoints follow. `widget layout` changes one breakpoint (desktop
unless `--breakpoint` is given) and keeps omitted numbers; widgets under the
new position move down and empty rows close up, so read the printed layouts.
`update` leaves omitted fields unchanged; `--auto-refresh` takes seconds
(1 to 3600). Dashboards are shared, but each user has their own pinned flags
and order: `dashboard list` prints them for the caller (dashboards they never
pinned or ordered last, oldest first; a new user's first visit pins the
oldest one, whoever created it), and `dashboard create` pins the new
dashboard last for the caller and for nobody else. Pin, unpin and reorder dashboards with
`hatch pin`.

`dashboard save` saves a whole layout as one change, as the editor's Save
does. Its file is the output of `dashboard get --json`, edited:

- `revision` stays as it was read. When the dashboard changed in the meantime
  nothing is saved and the command exits 6 with `DASHBOARD_CHANGED`: read it
  again and redo the change.
- When an App no longer offers one of the widgets (it was archived, or deployed
  without the widget), nothing is saved and the command exits 6 with
  `DASHBOARD_WIDGET_UNAVAILABLE`, which names all of them. Take them out of
  `widgets` and of each layout and save again; the `revision` still holds.
- `widgets` and `layouts` replace the layout. Every widget needs exactly one
  place in each of `desktop`, `tablet` and `mobile`. Settings and widget names
  in the file are ignored.
- To add a widget, give it an `id` of your own with the `appId` and `widgetId`
  from `dashboard widget available`; the printed result has its placement id.
- A widget the file leaves out is refused; `--remove-missing` takes it off the
  dashboard. Placements `get` does not print, because their App is archived,
  stay.
- Positions are saved as written. Overlapping widgets and sizes a widget does
  not support are refused with `BAD_REQUEST`, which names the nearest place
  that fits.

After `outcome_unknown`, run `dashboard get`: at the file's `revision` nothing
was saved; at a later one, compare its layouts with the file's.

A file that is not such a layout exits 2 with `invalid_input`, which names the
place. Other local rejections exit 2 with `invalid_arguments`: no field to
change, a blank
`--name` or `--description`, `--description` with `--clear-description`,
`--auto-refresh` with `--no-auto-refresh`, a number outside the grid of the
breakpoint, `--breakpoint` without a number, `delete` without `--yes`, a
`--limit` outside 1–100 and a `--cursor` that is not a printed `nextCursor`.
Platform errors: `NOT_FOUND` (5) for an unknown dashboard, App, widget or
placement; `BAD_REQUEST` (2) for a size the widget does not support, named in
the message; `CONFLICT` (6) for a widget that is already on the dashboard or
deleting the last dashboard.

## Agent chats

```sh
hatch agent session list --json
hatch agent session list --app my-app --limit 20 --cursor <next-cursor> --json
hatch agent session rename <chat-id> --title 'Trip planner'
hatch agent session delete <chat-id> --yes
```

Chats are shared by every user of the instance. `agent session list` prints
each chat's `id`, `title`, `appIds`, `providerId`, `modelId`, `messageCount`,
`updatedAt` and `activity`: `working` (a run is working), `needs_input` (a run
waits for an answer or an environment value), `failed` (the latest run failed
or was interrupted and none is working) or `idle`. `--app` keeps the chats
associated with one App, named by id or current slug; an unknown App is
`NOT_FOUND` (5). Chats come newest activity first; a chat with new activity
moves to the top, so it can be missing from later pages of a walk that started
before. `delete` stops a working run first and removes the chat's
messages, runs, uploaded attachments and Runner workspace; it needs `--yes`.
A Run cannot delete the chat it runs in (`CONFLICT`, 6). Reading a transcript,
starting a chat and sending messages are not CLI commands yet.

## Preferences

```sh
hatch preferences get --json
hatch preferences set --agent-message-mode queue
hatch preferences set --background-app-minutes 15
hatch preferences set --language zh-CN
hatch preferences set --clear-language
```

`preferences` reads and writes the caller's personal preferences. With a Run
credential they are the preferences of the user who sent the prompt the run
answers. `agentMessageMode` decides how a chat message sent while the Agent is
working is delivered: `steer` (the default) injects it into the running run
after its current tool calls finish, and several waiting messages go together;
`queue` waits until the run completes and then starts one run per message, in
send order. A change applies to messages sent afterwards.
`backgroundAppMinutes` (1–1440, default 5) is how long a minimised App keeps
running on the Desk, listeners and all; after that the Desk stops it and
reopens it on the page it was left on when it is opened again. `language` is
the language (`en` or `zh-CN`) of the Web UI in every browser the user signs in
to and of the Hatch apps; open pages switch the next time they load the
preference, and an app the next time it signs in. It is `null` while the user
has none picked, and each browser and app then follows its own language;
`--clear-language` leads back to that; an instance too old for it keeps the
language, and the command exits 8 with `unsupported_instance`. `set`
changes only the flags it is given and prints every preference.

Local rejections exit 2: `invalid_arguments` (a missing or unknown operation,
`set` without any flag, a flag given twice, a mode other than `queue` or
`steer`, minutes that are not a whole number from 1 to 1440, a language other
than `en` or `zh-CN`, `--language` with `--clear-language`, or a positional
argument). `set` saves the given flags in
the order agent message mode, background time, language; if a later one fails
after an earlier one was saved, the error keeps that failure's code and exit
status, names what was already saved, and with `--json` carries
`details.applied` (the saved fields). It says the failed field was not set only
when the platform refused it or the request never left; after a timeout or a
dropped connection (`outcome_unknown`) it says the outcome is unknown, so read
it back with `hatch preferences get`. Platform errors: `CONFLICT` (6) for a Run credential
whose run has no recorded user (created before preferences, or the user was
deleted).

## Homepage

```sh
hatch homepage get --json
hatch homepage set --page agent
hatch homepage set --dashboard <dashboard-id>
hatch homepage set --app my-app --entry /inbox
```

`homepage` reads and replaces the page the platform opens on for the caller
(Web Settings → Homepage; with a Run credential, for the user who sent the
prompt the run answers). Both print `target`, `available` and `path`:

- `target` is `{kind: "page", page}`, `{kind: "dashboard", dashboardId}` or
  `{kind: "app", appId, entryHash}`. Until something is saved it is the page
  `dashboard`, the default dashboard.
- `available` is false when that dashboard is gone or the App's live
  deployment has no page. The platform then opens the default dashboard and
  keeps the choice.
- `path` is the platform path it opens now.

`get` also prints `apps`, the Apps that can be a homepage. `set` takes exactly
one of `--page` (`dashboard`, `agent`, `apps`, `dashboards`, `executions`,
`settings`), `--dashboard` and `--app` (an id or a current slug), and replaces
the whole choice: `--app` without `--entry` opens the App's first page, also
when an entry was set before.

Local rejections exit 2 with `invalid_arguments` (none or several targets, an
unknown page, `--entry` without `--app` or longer than 512 characters, a
positional argument). Platform errors: `NOT_FOUND` (5) for an unknown App,
`HOMEPAGE_UNAVAILABLE` (6) for an unknown dashboard or an App without a page,
and `CONFLICT` (6) for a Run credential whose run has no recorded user.

## Account

```sh
hatch account name get --json
hatch account name set "Ada Lovelace"
hatch account avatar get --json
hatch account avatar set --file me.png
hatch account avatar clear
hatch account session list --limit 20 --json
hatch account session revoke <session-id> --yes
hatch account password set --file passwords.json --yes
hatch account api-key list --json
hatch account api-key create CI --expires-in-days 90 --json
hatch account api-key create Backup --never-expires
hatch account api-key revoke <api-key-id> --yes
hatch account passkey list --json
hatch account passkey rename <passkey-id> "My phone"
hatch account passkey delete <passkey-id> --yes
```

These act on the caller's own account (with a Run credential, on the account
of the user who sent the prompt the run answers).

`name` prints `name`, the nickname the platform shows for the user. `name set`
removes surrounding spaces and prints the name as stored; the email used to
sign in stays the same.

`avatar` prints `key`, the authenticated image `path` and its `sizes`; `key`
and `path` are `null` while initials are shown. `avatar set` takes a PNG, JPEG
or WebP file of at most 4 MB, sides 64 to 4096 px (`-` reads stdin); the
platform crops to a centred square, re-encodes and deletes the previous one.

`session list` prints the active login sessions: every browser, Hatch app and
CLI the user signed in with. Each has `id`, `createdAt`, `updatedAt`,
`expiresAt`, `ipAddress`, `userAgent` and `current`; tokens are never printed.
API keys are not sessions. Agent chats are listed by `agent session list`.
`session revoke` signs one out and prints `{id, revoked}`; `revoked` is false
when the caller has no active session with that id. The session the command
itself signs in with is refused (`LOGIN_SESSION_CURRENT`, 6): use
`hatch auth logout`. An API key or a Run is no session, so with one of those
`current` is false everywhere and every session can be signed out.

`password set` takes the passwords only from a file or stdin, as
`{"currentPassword": "…", "newPassword": "…"}`, and never prints them. The new
one has 8 to 128 characters. It signs out every other login session and prints
how many as `signedOutSessions`. The session the command signs in with stays;
an API key or a Run is no session, so with one of those every session is signed
out. API keys keep working. A wrong current password is refused with
`PASSWORD_INCORRECT` (6), an account without a password with
`PASSWORD_NOT_SET` (6).

`api-key list` prints `id`, `name`, `start` (the first characters),
`createdAt`, `expiresAt`, `lastUsedAt` and `current`, the key the command uses.
`api-key create` prints the same and, only this once, the `key` itself. Say how
long it works: `--expires-in-days` (1 to 3650) or `--never-expires`. A key has
the full authority of its user. `api-key revoke` ends one at once and prints
`{id, revoked}`, also the key the command uses.

`passkey list` prints `id`, `name`, `authenticator` (what keeps it, such as
`1Password`, where that is known) and `createdAt`. `passkey delete` prints
`{id, deleted}`. Adding a passkey needs a browser: Settings → Account in the
Web UI.

Local rejections exit 2: `invalid_arguments` (a missing or blank name, a missing `--file`,
`--yes` or id, a bad lifetime, `--limit` or `--cursor`), `invalid_input` (not an image, not
the two passwords) and `input_too_large`. Platform errors: `BAD_REQUEST` (2) for an image
that cannot be decoded or has unusable sides, `NOT_FOUND` (5) for a passkey to rename that
the caller does not have, and `CONFLICT` (6) for a Run credential whose run has no recorded
user.

## Server info

```sh
hatch server info --json
```

`server info` asks the connected platform which source revision its running
server was built from and prints `commit` (the full SHA) and `commitTime`
(RFC 3339), each `null` when the build recorded none. It is the same value as
the Web Settings → About page. `hatch version` is different: it prints the
revision the CLI itself was built from and works offline.

It also prints `builder`, the platform's dedicated Builders (the same as Web
Settings → Builder): `configured` says whether the platform accepts Builder
builds (`HATCH_BUILDER_TOKEN`), and `builders` lists each Builder heard from
in the last day, most recent first, with `id`, `concurrency`, `running`
builds, `lastSeenAt` and `online`. A Builder is online while it keeps asking
for work or renewing a lease. Without a configured Builder that is online,
`hatch app deploy` is refused (`BUILDER_UNAVAILABLE` or `BUILDER_OFFLINE`);
deploy with `--local`.

Local rejections exit 2: `invalid_arguments` (a missing or unknown operation,
an unknown flag or a positional argument).

### Agent Runner status

```sh
hatch server agent-runner --json
```

`server agent-runner` prints what Web Settings → Agent runner shows. `state`
is `offline` without a connected Runner, `attention` when an active run's
lease is expired or missing (the platform interrupts that run), and
`connected` otherwise. `runners` lists the connected Runners (`id`,
`protocolVersion`, `activeRuns`, `connectedAt`, `lastSeenAt`), and
`activeRuns` the Agent runs in progress, newest first: `runId`, `sessionId`,
`sessionTitle`, `status` (`running` or `blocked`), `runnerId` (`null` while the
run waits for a Runner), `runnerConnected`, `lease` (`live`, `expired` or
`missing`) and `startedAt`. `blockedRuns` and `staleLeases` count them;
`heartbeatIntervalMs` and `leaseTtlMs` are the limits in force.

### Tailscale

```sh
hatch server tailscale status --json
hatch server tailscale connect --hostname hatch
hatch server tailscale connect --auth-key-file key.txt
hatch server tailscale disconnect
```

The instance's own device in a Tailscale network, as in Web Settings →
Tailscale. `connect` answers at once, usually with `state` `starting`; repeat
`status` until it settles:

| `state`                       | What to do                                           |
| ----------------------------- | ---------------------------------------------------- |
| `starting`, `preparing-https` | Wait a few seconds and read it again                 |
| `needs-login`                 | A person opens `loginUrl`                            |
| `needs-approval`              | Approve the device in the Tailscale admin console    |
| `connected`                   | `origin` is the private HTTPS address                |
| `error`                       | `message` says why, and whether it retries by itself |

`problem` names what `message` tells of, such as `auth-key-rejected`,
`signed-out` or `magic-dns-disabled` ([all of them](../../docs/tailscale.md#from-the-cli)).
It is null for a problem without a name, and in every other state.

`--auth-key-file <path|->` signs in without a person. The key is never taken
as an argument, stored or printed; it only matters for a device that is not
enrolled yet.

`connect` and `disconnect` close the address before they answer. A command
that itself reaches the platform through that address is refused with
`tailscale_in_use` (exit 6); `--yes` runs it anyway, and its answer is lost
(`outcome_unknown`). An instance without the Tailscale program answers
`TAILSCALE_UNAVAILABLE` (exit 6).

### Platform UI package

```sh
hatch server platform-ui --json
hatch server platform-ui --out platform-ui.nshpkg --json
hatch app runtime-trust --out-dir trust
nsh verify --root trust/root-<keyId>.pub --revocations trust/revocations.json platform-ui.nshpkg
```

`server platform-ui` shows the signed platform UI package the instance serves
to the native desktop, iOS and Android apps, built with the instance so that
it matches its version: `{ nshAppId, version, build, hostApi, commit,
commitTime, nshVersion, sha256, size, keyId, bytecode }`. `nshAppId` is
`dev.hatch.app.platform-ui`. `version` is
`<release>+hostapi.<major>.<minor>.<commit>`, and `hostApi` is the same
`{ major, minor }`: the host contract the UI was built for. It runs on a host
that serves that major, whatever its minor. `build` grows whenever the
instance serves a different UI (another instance build, also after a rollback);
a key rotation re-signs the same build. `commit` and
`commitTime` are the instance build's, as `server info` prints them (`null`
without one). `keyId` is the release key that signed it, the one that signs
native App packages, so `app runtime-trust` verifies it.

Without `--out` only the description is fetched. `--out` downloads the
package and writes it in one rename after its size and SHA-256 match the
description, then prints the description with `path`. `--out -` writes the
bytes to stdout instead. The first request signs the package with the active
release key, and after a rotation the next one signs it with the new key. If
no native deployment has created the instance's signing keys yet, the first
request creates them. See `docs/platform-ui-host.md` for what hosts check.

Errors: a positional argument, `--force` without `--out`, an empty `--out`,
and `--out -` with `--json` or `--force` exit 2 with `invalid_arguments`
before any request. An existing `--out` file without `--force` exits 6 with
`output_exists`. `PLATFORM_UI_UNAVAILABLE` (the instance was built without
the package, or its description is unreadable; from source, run
`pnpm build:platform-ui`) exits 6. `PLATFORM_UI_CHANGED` (the instance began
serving another build while answering, during a rolling upgrade) exits 6 and
can be retried as is. A download
that does not match its announced size and SHA-256 writes nothing and exits 7
with `package_incomplete`.

## Users

```sh
hatch user list --json
hatch user delete <user-id> --yes
hatch user signup get
hatch user signup set --open
hatch user signup set --closed
```

The accounts of the instance and who may create one, as in Web Settings →
Users. Every account has the same rights. `list` prints them oldest first with
`currentUserId`, the account the command acts for.

`user delete` is permanent and needs `--yes`. It removes the account's
sessions, passkeys, avatar and personal settings, and its API keys stop
working; Apps, dashboards and Agent chats stay. The account the command acts
for and the last account are refused with `BAD_REQUEST`.

`user signup set` opens or closes sign-up at once. There is no command that
creates an account: a new user signs up in the browser and chooses their own
password there.

## Notifications

`hatch notification ...` manages the notification center with a user session,
API key or Agent Run credential. In a Run, `--group` and `--destination` sends
come from `Hatch Agent`. `hatch help notification` lists its commands and groups. `send` takes exactly one recipient. `--channel`
acts as that Channel (its id, not its token): its kinds, dedupe scope and
routes apply, and `--kind` is required. `--group` and `--destination` deliver
straight there from you, never routed, with `--kind` optional (default
`message`). `update` and `recall` take only the notification id (ids are
globally unique) and change any notification, whatever sent it:

```sh
hatch notification send --channel <channel-id> --kind build.failed --title 'master is red' --json
hatch notification send --destination <destination-id> --title 'Deploy finished' --json
hatch notification send --group <group-id> --title 'Disk 95% full' --priority high --json
hatch notification update <notification-id> --title 'master is green' --clear-body --json
hatch notification recall <notification-id> --json
```

`notification group update <id>` with `--add-destination` and
`--remove-destination` (repeatable) changes only the members it names, also
when others edit the group at the same time; `--destination` replaces the
whole list. A platform from before these two flags leaves the group's members
as they are, and the command fails with `platform_unsupported` (exit 6).

`--priority` sets how phones present it: `high` (or `1`) is time-sensitive
and shows during Focus and Do Not Disturb, `normal` (`0`) is the default, `low`
(`-1`) arrives quietly, and `lowest` (`-2`) is never pushed to phones but stays
in history and still reaches webhooks and Apps. Write negative numbers as
`--priority=-1`; anything else, including Pushover's emergency `2`, is
rejected locally (exit 2). Priority cannot be changed later. `get` prints the
priority and `list` marks non-normal ones next to the status.

`update` changes only the flags given: `--clear-body`, `--clear-url` and
`--clear-data` clear a field, and `--auto-open-url` / `--no-auto-open-url` set
whether a phone tap opens the URL (without either, a newly added URL opens on
tap, a cleared one stops and a replaced one keeps the setting). Kind, dedupe
key and occurrence time never change. Phones replace the notification without
alerting again; webhook and App destinations that take edits and recalls
receive `hatch.notification.updated`. `recall` removes it from phones, cancels
deliveries that have not happened yet and sends `hatch.notification.recalled`
where edits and recalls are taken; it cannot be undone. Both answer
`{revision, changed}`; `changed: false` means nothing new happened and nothing
was sent. An edit with no change flag, or a blank recipient id, is rejected
locally (exit 2); an unknown notification id is not found (exit 5); editing a
recalled notification or sending to a disabled Channel or destination is a
conflict (exit 6).

### Content: text, Markdown or a card

`send` takes exactly one kind of content, and `update` may switch to any of
them:

- text: `--title` with an optional `--body`;
- Markdown: `--markdown <source>` or `--markdown-file <path|->` (headings,
  emphasis, lists, quotes, code, links, tables; at most 16 KiB);
- a card: `--card <markup|json>` or `--card-file <path|->`. Text whose first
  non-space character is `{` is a JSON render tree
  (`{"type":"Card","props":{…},"children":[…]}`), sent as `card_json`;
  anything else is card markup, sent as `card_markup`.

`--summary <line>` is one plain line (at most 200 characters, no line breaks)
that phone pushes and lists show. Markdown and card notifications need it on
`send`; a text notification may have one, shown in its push instead of the
body. On `update`, `--markdown`/`--card` keep the current summary unless
`--summary` replaces it (the platform rejects the edit naming `summary` when
there is none). `--title`/`--body` switching a Markdown or card notification
to text drop its summary unless `--summary` gives one, and `--clear-summary`
removes a text notification's summary.
`get` prints the format and summary, then the body (text), the Markdown
source, or a card's plain text and canonical markup, which `--card` takes
back; `list` shows each format with the title or summary, and `revisions`
marks Markdown and card versions.

```sh
hatch notification send --group <group-id> --markdown-file notes.md --summary 'v12 released' --json
hatch notification send --group <group-id> --summary 'CI failed on PR #261' \
  --card '<Card icon="pr" status="CI failed" tone="danger"><Title>PR #261</Title><Steps><Step state="failed" detail="2m 14s">e2e/login</Step></Steps></Card>'
hatch notification update <notification-id> --card-file card.xml --silent
hatch notification card check --file card.xml
hatch notification card catalog --json
```

Everything is checked locally with the platform's compilers before any
request. `notification card check (<markup|json> | --file <path|->)` runs
the same check offline, with no login and no request, and prints the plain
text, the reply form the card's inline inputs make and the canonical markup
(`--json`: `{ok:true,text,markup,reply,content}`).
`notification card catalog` lists every component and inline mark with where
it may go, what it holds and each attribute's type, allowed values, default
and whether it is required (`--json`: `{root,limits,components}`); it is
offline too.

Local rejections exit 2. Contradictory or incomplete flags are
`invalid_arguments`: two kinds of content, `--markdown`/`--card` together
with `--title`, `--body`, `--clear-body` or `--clear-summary`, a Markdown or card `send` without `--summary`, a summary
that is blank, has a line break or is over 200 characters, `--summary` with
`--clear-summary`, a card with inline inputs (`<Choice>`, `<Buttons>`,
`<Input>`, which make the reply form) together with `--reply`, or more than one
input read from stdin. Content the platform would reject is
`invalid_content`: the message names the flag and lists one
`line:column: message` per problem (or `path: message` for a JSON tree),
naming the components or attributes allowed there, and `--json` carries them
as `error.details.issues` (`[{message,line?,column?,path?}]`). For example:

```text
--card:
  1:7: <Card> tone must be one of neutral, info, success, warning, danger, working
  2:3: <Titel> is not a component; allowed inside <Card>: Column, Row, …
Components and props: hatch notification card catalog.
```

### Reply forms

`send --reply <json>` (or `--reply-file <path|->`) asks for one answer; the
form is checked locally with the platform's rules and an invalid one exits 2
with the field to fix (`--reply: fields.0.options: …`). Answer it as the
signed-in user with `respond`; repeat `--answer` for each option of a
`multiple` field, or pass the whole object with `--answers`/`--answers-file`:

```sh
hatch notification send --channel <channel-id> --kind deploy --title 'Deploy v2.4?' \
  --reply '{"fields":[{"id":"decision","type":"buttons","label":"Approve?","options":[{"id":"approve","label":"Approve"},{"id":"reject","label":"Reject"}]}]}'
hatch notification respond <notification-id> --round 1 --answer decision=approve --json
hatch notification list --reply-state awaiting
hatch notification list --order activity
hatch notification unread
hatch notification unread --after-id <notification-id> --after-at <activity-time>
hatch notification unread --after-time <time>
hatch notification mark-read --latest
hatch notification mark-read --through <notification-id> --at <activity-time>
```

Each question takes one answer and it is final: answering again, or answering
a recalled notification, is a conflict (exit 6), and so is an answer with
`--round <n>` after an edit asked a new question (round from `get`), so an
answer meant for an earlier question never lands on a new one. An answer that does not
fit the form is `BAD_REQUEST` (exit 2) naming the field. To ask a new
question on the same notification, edit it with
`update <id> --reply <json>` (or `--clear-reply`); the new round takes its own
answer, and `revisions <id>` lists earlier versions and every answer. `get` shows the form,
the answer and its deliveries. Answers go where response routes send them:

```sh
hatch notification response-route create --source-type channel --source <channel-id> --destination <webhook-id>
hatch notification response-route create --source-type channel --source <channel-id> --agent --agent-instructions 'When the answer is Fix it, fix the failing check.'
```

A response route targets a webhook, or an App whose manifest sets
`notifications.destination.responses` (`destination list` marks those
`responses`). `--agent` without any AI model on the instance is
`NOTIFICATION_AGENT_NO_MODEL` (exit 6). `retry` also retries failed answer
deliveries. `destination enable` for a device whose user turned push off in its
app is `NOTIFICATION_DEVICE_PUSH_OFF` (exit 6): only that app can turn it on.

`unread --after-id <id> --after-at <time>` counts from a read position the
caller had (a read-through id and time `unread` printed), and
`--after-time <time>` from a time with none read; the position printed stays
the caller's own. Times are RFC 3339 with an offset; a half-given or mixed
position, or a time that is not a real date, exits 2 with
`invalid_arguments`. An instance from before these flags ignores them and
counts from the caller's own position, without saying so.

`hatch notification delete <notification-id> --yes` permanently removes a
notification and its delivery history, whatever sent it; it cannot be undone
and answers `{}`. Without `--yes` it is rejected locally (exit 2). It sends nothing: copies already on phones, webhooks and Apps
stay, so recall first to remove it from phones. Deliveries not yet made are
dropped, and the dedupe key is free again. An unknown id is not found (exit 5).

Webhooks take edits and recalls only with `webhook create --lifecycle-events`
or `webhook update <id> --lifecycle-events` (`--no-lifecycle-events` turns it
off); `destination list` marks them `edits+recalls`.

`hatch notification apns-credential` manages the APNs keys for iOS apps with
another bundle id than the instance's default key is for, such as a standalone
build of one App (`docs/notifications.md`, "Keys for other iOS apps"):

```sh
hatch notification apns-credential list --json
hatch notification apns-credential add --topic com.example.todo --team ABCDE12345 \
  --key-id KEYID12345 --key-file ./AuthKey_KEYID12345.p8 --environment production --json
hatch notification apns-credential replace <id> --key-id KEYID67890 --key-file - < AuthKey_KEYID67890.p8
hatch notification apns-credential delete <id> --yes
```

`list` prints `{defaultCredential, credentials}`; the default key (built in, or
set with `HATCH_APNS_*`) is read-only here. `deviceCount` is how many
registered devices a key signs for, and `devicesWithoutKey` how many of them
have no key once a stored one is deleted; the default key takes over the
others. A key may serve one environment or both, so `--environment` is what
Apple shows for it: `production` (TestFlight, ad hoc and App Store builds),
`sandbox` (builds run from Xcode) or `both`. The key is read only from
`--key-file` (a path, or `-` for stdin, at most 4096 bytes) and never printed.
A file that is not a `.p8` key exits 2 (`invalid_input`, or `APNS_KEY_INVALID`
when the platform refuses the key). A second key for the same app and environment,
or one of another team, is a conflict (exit 6): use `replace`, which keeps the
team and environments unless `--team` or `--environment` changes them. `delete`
needs `--yes`, cannot be undone and prints `{devicesWithoutKey}`: those devices
stay registered but receive no pushes until their app has a key again.
`destination list` names each device's app and says when it has no key.
