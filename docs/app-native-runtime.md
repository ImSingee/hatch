# Native App runtime

How an App with `app.runtime: 'native'` is built, served and hosted. The
frontend is NSH TSX ([nsh.dev](https://nsh.dev)) instead of a React page; the
backend, proto, Data Tables, widgets and the rest of the manifest are the same
as for a `web` App. This document is the contract for anyone writing a shell
that runs these Apps (the web player and the iOS, Android and desktop shells)
and for the UI library that Apps import.

## Manifest

```ts
app: { entry: 'app/main.tsx', runtime: 'native', routes: [...] }
```

- `runtime` is optional; `web` is the default and the only value older
  manifests have. Unknown values are rejected. A native App has no `html`.
- The entry must sit directly in `app/`. Files under `app/custom/` may use
  `nsh` directly (canvases, games); every other App file takes its UI from
  the catalogue library.
- No compatibility version changes: the runtime is read per deployment from
  `manifestNormalized.app.runtime` (`'native'`, absent for `web`), next to
  `app.nshVersion`, the NSH release it was built with. Rollback between a
  `web` and a `native` deployment works because each deployment carries its
  own runtime.

`hatch app get` reports both as `frontend.runtime` and `frontend.nshVersion`.

Widgets have a runtime of their own, `widgets[].runtime` (`web`, the default,
or `native`). A `native` widget is a component of the App's native frontend:
its entry is a `.ts`/`.tsx` file under `app/` (other than the App's entry)
that default-exports it. A manifest with a native widget must have
`app.runtime: 'native'` and `capabilities.frontend`; the error names the
widget. The normalized manifest records `runtime: 'native'` on such a widget
(absent for `web`), so old deployments read as web widgets, and the public
manifest view, `DashboardWidget.runtime` and `AvailableWidget.runtime`
report `web` or `native`. No compatibility version changes.

`templates/default-app` is native, so every App `hatch app create` makes
starts on this runtime with `@hatch/ui`; the manifest default stays `web`,
so existing and imported Apps keep their runtime.

## UI library

`@hatch/ui` (`sdk-internal/ui`) is a source-form SDK (`form: 'source'` on
`UI_SDK` in `sdk-internal/definitions.ts`): `pnpm hatch-sdk:build` copies
`src/` to `dist/` byte for byte, because NSH compiles the library with the
App, and its entries are `runtime: 'native'`, so they are in `nsh.json` and
never in the web/Deno import map or `.hatch/tsconfig.json`. Its `nsh` field
supplies the theme (`buildAppTheme`) and the Tailwind extension every native
App gets.

Its second entry, `@hatch/ui/card` (`src/card/`), draws the notification
card render tree: one component per catalog type, and `CardMarkup` /
`CardTree`, which compile markup or a tree and hand each node to those
components. The compiler is the platform's own
(`packages/hatch-platform-api/notification-content-compile.ts` and the
dependency-free modules it imports), copied into `src/card/content/*.gen.ts`
by `sdk-internal/ui/scripts/generate.ts` because a source-form SDK ships
only its `src/`; `<Markdown>` inside a card is read with NSH's
`TextView.parse` and mapped to the blocks the platform's remark reader makes.
Markdown with more than 100 lists and quotes in each other shows as it is
written, here and in the chat components (`src/markdown.ts`): NSH's reader
takes about the cube of their number.
The `card` fixture of `sdk-internal/ui/test/nsh.test.ts` holds every
notification example to the outline the platform derives
(`notification-content-outline.ts`) on every look.

The library keeps the App's address and title in the shell itself
(`src/core/shell.ts`): `AppShell`'s selected section is the first segment of
the route and a `NavStack` given `routes` maps its pages to the rest; both
start from `host.params.route`, report with `hatch.nav.setRoute` and follow
`hatch.nav`; the title of the deepest shown `Page` goes to
`hatch.nav.setTitle`. Hidden content (an unselected section, a page under the
top of its stack) reports neither.

## Checkouts

A native App's checkout gets the same generated files a deploy writes. The
SDK payload (`SdkService/GetSdk`) carries `.hatch/native/nsh.json` (every key
but the App's own) and `.hatch/native/app-tsconfig.json`; the CLI's
preparation adds the App's name, id and entry (`src/app-native-config.ts`),
writes the root `nsh.json` and `app/tsconfig.json`, and lists both and `.nsh/`
in `.git/info/exclude`. `.hatch/tsconfig.native.json` type-checks every other
authored file (backend, widgets, schema). In the Agent's shell, `PATH` holds
the pinned `nsh` and `NSH_TSC` the platform's TypeScript, so its local checks
use the same release and compiler as a deploy.

## Toolchain

The platform runs one pinned NSH release, `NSH_VERSION` in
`src/server/apps/native/nsh-toolchain.ts` (0.12.0). It finds `nsh` at
`HATCH_NSH_BIN`, then on `PATH`, `~/.local/bin`, `~/.nsh/bin` and
`/opt/nsh/bin`, and refuses any binary whose `nsh --version` differs; the
error says how to install the pinned release. The Docker image installs the
Linux CLI and the web runtime component from the GitHub release, each checked
against a SHA-256 (`Dockerfile`, `nsh` stage; CI installs from the same pin).
`nsh check` uses the platform's own TypeScript 7 (`NSH_TSC`), so deploys never
download a compiler; NSH's cache lives in `<HATCH_DATA_DIR>/cache/nsh`. A local
build (`hatch app deploy --local`) needs the same pinned `nsh` on that
machine, found the same way; the CLI passes its pinned TypeScript as
`NSH_TSC` and caches in `~/.cache/hatch/nsh`. The platform accepts a native
package only from that NSH version.

Upgrading NSH is a deliberate change: read NSH's compatibility notes, update
the version and every SHA-256 (the `Dockerfile` ARGs and
`NSH_RELEASE_SHA256`; a test compares them), rebuild the UI library, run the
catalogue screenshots on every shell, and keep serving the old web runtime for
deployments built with the old version. That last part needs no work per
upgrade: a deployment's page, its bundled `player.js` and the runtime
directory its page names (`/api/app-runtime/nsh/<its version>/`) are fixed
when it is built, rollback and activation never rebuild, and the runtime
store below keeps every version's files. The image carries only the pinned
`nsh`; it does not need older releases to serve older deployments.

The native shells are released apart from the platform, and people update
the platform and their apps separately, so an upgrade goes in two steps:

1. **The apps first.** The iOS and Android apps
   (`clients/phone-core/nsh-sdk.json`, and the `com.longbridge.nsh:nsh` coordinate
   in `clients/android/app/build.gradle`) and the desktop app
   (`clients/desktop/Cargo.toml`) move to the new runtime and are
   released while the platform still builds with the old one. A newer runtime
   runs the packages older releases built, their bytecode too while its
   format is unchanged (`hatch-nshpkg version` prints it). An App whose own
   code (`app/custom/`) uses an NSH API the new release removed stops loading
   on the new apps (it still runs on the web); its source must change first
   (`skills/building-apps/references/frontend-native.md`). A package keeps its imports of NSH modules
   as written, so searching every deployment's package input finds these
   Apps before the apps are released. For an export `Name` of `nsh`:

   ```bash
   rg -l -P 'import\{[^}]*\bName\b[^}]*\}from"nsh"' \
     "$HATCH_DATA_DIR"/artifacts/*/*/native-package/files/bundle.js
   ```

   The path names the App id and the deployment id; an older deployment
   matters too, since a rollback makes it live again.

2. **Then the platform.** A package needs the runtime it was built with or a
   newer one, so once the platform builds with the new release, its new
   deployments open only in apps that have it. An older app refuses such a
   package and asks the person to update the app: it knows NSH's words for a
   package that needs a newer runtime, and for a package format it does not
   read (`incompatible_package` in `docs/platform-ui-host.md`). A test keeps the
   platform's pin at or below the apps' runtimes. The Builder moves with the
   platform: a build from the other release is refused, and retrying it on
   the upgraded Builder works. A `--local` deploy needs the new `nsh` on
   that machine.

Rollbacks and re-signing keep working across an upgrade: `hatch-nshpkg`
packs a package input whatever NSH release extracted it (the input format is
the same), keeping the input's minimum runtime, and keeps its bytecode only
when it is in the tool's format. A signed package is kept under the release
that packed it, so after an upgrade the live deployment is packed again by
the new tool rather than served with bytecode for the old runtime. Rolling
an upgrade back is pinning the old version again; deployments built in
between keep the newer runtime on the web, but the older `hatch-nshpkg`
refuses their inputs (`input_too_new`), so they have no native package
until the platform is upgraded again or they are deployed again.

## Build and deploy check

The deployment build (`buildAppSource` in `src/app-build/produce.ts`, run by
the dedicated Builder or the CLI) hands a native frontend to
`buildNativeFrontend` (`src/app-build/native.ts`) after the existing source
steps (install, SDK, Connect codegen, the toolchain check of backend, widgets
and schema). In the disposable build copy it:

1. Writes `nsh.json` at the App root and `app/tsconfig.json` next to the
   entry. Both are generated, never authored: an authored root `nsh.json` or
   `app/tsconfig.json` is overwritten, any other `nsh.json` fails the deploy,
   and `.nsh/` caches are removed. `nsh.json` holds `entry: app/main.tsx`
   (so NSH takes the App root as the app directory even when `app/` holds an
   `App.tsx`; imports must stay under that directory), the grant, one exact
   alias per SDK entry (`NATIVE_APP_SDK_DEFINITIONS` in
   `sdk-internal/definitions.ts`), `appearance: light`, the theme and, when
   the UI library contributes one, its `tailwind` extension. It never holds
   `dependencies` (NSH modules), which `nsh` would fetch and build with
   Cargo. NSH reads every key it holds: a key NSH does not know would make
   `nsh build` print `warn nsh.json: …`.
   With native widgets the build also writes `app/__hatch_widgets.tsx`, a
   registry importing each widget's entry and handing them to `@hatch/ui`
   (`registerWidgets` from `@hatch/ui/surfaces`, with `widgetHost` from
   `@hatch/app/widget`), and `app/__hatch_entry.tsx`, which imports the
   registry, then the App's entry, then calls `startSurfaces()`; `nsh.json`
   then names that entry, and every later step builds it. An authored file
   with either name fails the deploy. Once widgets are registered, `mount`
   only records the App, and the generated entry's own code renders the
   surface: NSH takes in `nsh.json`'s theme and Tailwind tokens when the
   entry module's code runs, after its imports, and warns about every token
   class a surface draws before then. One bundle and one signed
   package carry the App and its widgets.
2. `nsh check <entry>`: types, including token names.
3. Source rules NSH does not enforce (`source-rules.ts`), over the App files
   the entry reaches, parsed by the platform's TypeScript (JSX-aware, with
   bindings resolved):
   - outside `app/custom/`, no import of `nsh` or `nsh/*`;
   - no namespace import (`import * as base from 'nsh/base'`) or `export *`
     of an `nsh` module, `app/custom/` included: the web player links `nsh`
     imports by name, and such a module deploys but cannot start there
     (type-only forms, `import type * as` and `export type *`, are erased
     and allowed);
   - no bare colours: arbitrary Tailwind colour values (`bg-[#f00]`) and
     Tailwind palette classes (`bg-red-500`, `text-white/80`) in any string
     or template literal (JSX text is not a string), and colour literals
     given to colour style keys (`color`, `*Color`, `fill`, `stroke`,
     `fillStyle`, `strokeStyle`) in objects, JSX attributes and assignments;
   - no call of a streaming RPC method, optional calls included, on a
     Connect client of the service that declares it: a call whose receiver
     binds to `const client = createClient(ThingsService, transport)`, or
     `createClient(ThingsService, t).watchThings(...)`. The bridge carries
     unary calls. A same-named method on anything else, a shadowing local
     included, is not a finding; a client passed on under another name is
     not followed, and its streaming calls fail at run time with
     `unimplemented`.
4. `nsh build --release`; a warning about an unknown class fails the deploy.
5. Start-up check: `nsh test app/main.tsx --web-host <canned host>`. NSH
   opens the App headless for about 1.2 s; a throw while rendering or
   starting fails the deploy. With native widgets it runs
   `nsh test app/__hatch_surfaces.test.ts` instead, a generated test file
   that opens the generated entry once per surface, each on an engine of its
   own for the same 1.2 s: the App (no `surface`), then each native widget
   with `host.params` `{ surface: 'widget:<id>', units }` (its
   `defaultSize`); a failure names the surface. This runs App code, so on
   the Builder it runs under the sandbox identity (refused in production
   without it, like manifest evaluation), with the generated grant (no
   network, files or URLs), a canned host that answers `hatch.rpc` with
   empty messages, `hatch.data.query` with no rows and the widget reports
   with `{ ok: true }`, and a limit of 60 s plus 5 s per native widget.
6. `nsh package --target web` links the App's module for the web player.
   Every file it writes must be a runtime file, an App file or a file of
   its own page (which the player page replaces); any other file, or a
   referenced file it did not write, fails the build, so a new kind of file
   from an NSH upgrade cannot go unserved.

Source diagnostics (types, source rules, unknown classes, a start-up throw)
name App-relative files and lines (`app/main.tsx:12:7`); other failures name
the step or rule that failed (an entry outside `app/`, a missing toolchain).
A build that rejects the source fails its deployment with `app_build_failed`
and the build output as its message, so `hatch app deploy` exits 2 and prints
it, and nothing was released. A local build that fails for another reason
exits differently: a missing tool or a build that times out or stops without
a result exits 7, and an unexpected error while preparing it exits 6.

The build package carries the release bundle, the App's linked module, its
`nsh package` description, the runtime files and the App's `nsh publish`
package (`app/native/package.nshpkg`, see [Signed packages](#signed-packages)). The platform makes the
player from them (`src/server/apps/native/player.ts`): it copies only the
App files the description references, and writes the player script, styles,
fonts, configuration and page itself.

Outputs, in the deployment's `app/` directory:

| File                                                  | What                                                                                                                      |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `index.html`                                          | The player page (below).                                                                                                  |
| `player.js`, `player.css`, `fonts.css`, `fonts/`      | The player script (`@hatch/app/native/player`, bundled per deployment) and the Desk fonts under the names the theme uses. |
| `web/app.<digest>.js`, `web/facades/`, chunks, assets | The App's linked module for the web runtime.                                                                              |
| `bundle.js`                                           | The release bundle.                                                                                                       |

`nsh package` links each App its own engine, but every runtime file it writes
is named by its content. Packages come from builds the platform does not
trust, so it publishes their runtime files (the runtime module, the engine
`.wasm`, side modules, data files and `browser.<digest>/`, with their
`.br`/`.gz` copies) as one runtime set to
`<HATCH_DATA_DIR>/app-runtime/nsh/<version>/sets/<digest>/`, named by the
SHA-256 over every file name and its bytes, write-once
(`publishRuntimeSet`). No package can replace or add a file another App's
player loads. Deployments share a set only when every runtime file name and
its bytes match, as with the same NSH release and the same side modules.

## Signed packages

Native shells (iOS, Android, macOS, Windows) load an App as a signed `.nshpkg`.
The signature protects the package in transit and in a shell's cache, lets a
shell load its bytecode, and keeps a shell from going back to an older build.
It is not a security boundary: a shell trusts the instance its user signed in
to, and what an App may do is decided by the capabilities the shell grants.

**Keys.** The instance has a root key and a release key the root certifies
for `dev.hatch.app.*`, for ten years of signing (a package signed in that
window stays valid after it). The same release key signs the platform UI
package the instance serves to the native hosts, under
`dev.hatch.app.platform-ui`, an id no App's package can have
([Platform UI and its host](platform-ui-host.md#the-instances-package)). The
keys are created when the first package is signed (a native deployment goes
live, or a host asks for the platform UI package), in
`<HATCH_DATA_DIR>/keys/` (the directory `0700`, the
secret keys `0600`), as one set generated beside its place and moved there in
one rename under an advisory lock, so platform processes racing to create it
end with one set and a set that exists is never replaced. No secret key leaves
that directory: the platform hands their paths to `hatch-nshpkg` and never
reads them otherwise, and the Builder never receives them.
`GetAppRuntimeTrust` (`hatch app runtime-trust`) returns the public material:
the root public keys, each release key with its certificate (active,
revoked), and the newest revocation list the root signed (sequence 1, empty,
at creation).

**Package input.** A build runs `nsh publish` with `--id`, `--app-version`
and `--build` always explicit, signed with a key the build makes for itself
and throws away, and puts the package and that key's root in the build
package. The platform trusts neither. When it accepts the build
(`finalizeBuild`), `hatch-nshpkg extract` opens the package with that root
(the files arrived as the build wrote them), checks it is this App (its NSH
id, name and version `1.0.0`, minimum runtime `NSH_VERSION`, bytecode for
this runtime) and that it declares exactly the capabilities the platform
derives from the manifest it evaluated from the committed source
(`nativePackageCapabilities`). A package that declares anything else fails
the deployment with `app_build_invalid`: a Builder cannot give an App a
capability its commit does not. An extension package is refused the same
way. The files are kept unsigned in the deployment's immutable artifact
(`native-package/`, never served) with the platform's capabilities, which
every package signed from them carries, and with what the build needs of
its host (the Rust nshm and runtime parts NSH recorded, `requires` and
`parts`), so a host without them refuses every package signed from it
instead of failing while running it.

**Bytecode.** The package input keeps the build's bytecode, whether a
Builder built it or the `hatch` CLI of a `--local` deploy did and uploaded
it. Hatch is self-hosted: the users who can deploy an App, and whoever runs
the `hatch` CLI with their credentials (their Agent included), are trusted,
as the Builder is (see
[What a build is trusted with](app-builds.md#what-a-build-is-trusted-with)).
So shells load the bytecode of either build as trusted input, and need not
compile the source. Capabilities are not taken from the build: a package
always declares the ones the platform derived from the committed manifest.
A `--local` deployment built while the platform still dropped the bytecode
of `--local` builds keeps a source-only input, so its packages stay source
only, also after a rollback to it; deploying again includes the bytecode.

**Activation counter and repacking.** `apps.activation_seq` grows by one in
the transaction that makes a deployment live, deploy or rollback. A signed
package is the deployment's package input packed by `hatch-nshpkg pack` with
that value as its build number and signed with the active release key. A
rollback therefore ships the older code, byte for byte, as a newer build,
which shells accept: they refuse a build older than one they accepted. A
package is repacked rather than signed again, because signing again keeps a
package's build number. Packing needs no build environment. The package is
made right after the activation commits and again on request whenever it is
missing (a crash, a new release key), under
`<HATCH_DATA_DIR>/native-packages/<app>/<build>-<deployment>-nsh<version>-<key>.nshpkg`,
where the first one written for a name wins.

`GetAppPackage` (`hatch app package`) streams the live package: a
description (deployment, version, build, NSH id, SHA-256, size, release key,
whether it carries bytecode), then its bytes in 256 KiB chunks. Streaming
keeps the download on the same Connect API and credential as everything
else, with no download URL to sign, expire or leak into logs; packages are
small. Any valid credential may call it, an Agent Run's included. An App
without a live deployment answers `APP_NOT_DEPLOYED`, a web frontend
`APP_NOT_NATIVE`.

**Deployments before signed packages.** A native deployment released before
this has no package input, and the platform does not build App code to make
one. It keeps working on the web; `GetAppPackage` answers
`APP_PACKAGE_UNAVAILABLE` until the App is deployed again (or rolled back to
a version deployed since). Deploying is safe to repeat and needs nothing
else.

**Rotating the release key.** `RotateAppReleaseKey` (`hatch app release-key
rotate`) has the root certify a new release key for `dev.hatch.app.*`, for
ten years of signing, and makes it the active key. It is meant to run well
before the active key's ten years end, or whenever an operator wants a fresh
key. The key it replaces stays certified and unrevoked, so every package it
signed keeps verifying. Shells see the new key in the next
`GetAppRuntimeTrust`.

Packages are re-signed on demand, never in bulk. A live package is derived
data named by its build, deployment and release key. Only
`GetAppPackage`/activation reads that directory. After a rotation, the next
request (or the next activation) for an App packs its live input again with
the new key, at the same build number, and removes the copy the old key
signed. Shells accept a build equal to the one they hold, so the re-signed
package replaces the old one without looking like a rollback. The platform
UI package (`GetPlatformUiPackage`, under
`<HATCH_DATA_DIR>/platform-ui-packages/`) is re-signed the same way. A bulk pass
would sign packages for Apps nobody opens, and would race activations that
the on-demand path already handles. Nothing is lost by waiting: the old key's
packages stay valid until that key is revoked.

**Revoking a release key.** `RevokeAppReleaseKey` (`hatch app release-key
revoke <key-id> --yes`) is for a key that leaked. It takes a key that is not
active. The root signs the next revocation list, one sequence higher, which
adds the key and keeps every earlier entry; a shell keeps only the newest
list, so a dropped entry would load again. The key's secret is deleted, and
its public key and certificate stay listed (`revoked: true`). Shells that
apply the list refuse every package the key signed, cached ones included,
and fetch the re-signed package. The active key cannot be revoked
(`RELEASE_KEY_ACTIVE`). For a leaked active key, `hatch app release-key
rotate --revoke-previous --yes` rotates and revokes it in one change.
Revoking a key twice changes nothing. Revocation cannot be undone.

Every change to the key set runs under the advisory lock its creation takes
(namespace 11), so changes from several platform processes apply one after
another. Each file is replaced in one rename and synced with its directory
before the change is acknowledged. Trust reads take the same lock shared, so
a response always describes one key set.

The order is the new key's files, then `state.json`, then
`revocations.json`, so a crash leaves a usable set:

- **Every revocation is recorded first.** The key is added to
  `pendingRevocations` in `state.json` before the list changes. For
  `rotate --revoke-previous` this is the same write that makes the new key
  active.
- **Then the list, then cleanup.** The root signs the next list, the key's
  secret is deleted, and only then is the pending entry cleared.
- **Recovery.** The next change to the key set, or the next trust read (what
  shells fetch), retries a revocation still pending. When finishing it
  fails again, the trust read still answers with the trust material as it
  stands, because shells read the trust before they open any package, and
  the next change or trust read retries what is left. Revoking a key the
  list already names also finishes what was left undone, without signing a
  new list.
- **A rotation whose revocation fails.** If the rotation took effect but the
  revocation failed, the response says so (`previousRevocationPending`)
  instead of failing. Rotating again would replace the new key, so the
  pending revocation is left to the next change or trust read.
- **Safe retries.** A rotation can also fail outright after the new key
  became active, for example while syncing `state.json`'s directory or reading
  the trust for the response. To retry safely, name the key that should
  still be active: `expected_active_key_id` (`--expect-active`) rotates only
  while that key is active and otherwise fails with `RELEASE_KEY_CHANGED`
  without rotating; like every change, it may first finish a revocation an
  earlier change left pending. A retry after a rotation that took effect, or after a
  concurrent one, is refused instead of replacing the new key.
- **A package signed during a rotation.** If a rotation revokes the key a
  package is being signed with, the package is signed again with the key
  that is active then.

Any valid credential may call both RPCs (the platform is self-hosted, and
everyone who can sign in may deploy Apps). There is no Web UI for them.

**Not covered: the root key.** The root key does not rotate. Shells pin the
roots they were given, so a new root needs every shell to trust it before
anything is signed under it. That is a separate, deliberate migration with
no command. A leaked root key means resetting every shell's trust.

`hatch-nshpkg` (`packages/hatch-nshpkg`) is built on the `nsh-package` crate
of the pinned release (`=0.12.0`) from the repository's source and
`Cargo.lock`, in the Dockerfile's `nshpkg` stage and in CI; locally,
`pnpm nshpkg:build` puts it in `bin/` (or set `HATCH_NSHPKG_BIN`).

## The web player

`/app/<slug>/embed/` serves the deployment's `index.html` for a native App.
Every response of that frame carries

```text
default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self';
img-src 'self' blob: data:; font-src 'self' data:; media-src 'self' blob:;
connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none';
frame-ancestors 'self'
```

The page has no inline script. It carries `<meta name="hatch-app-runtime"
content="native">` and its configuration as JSON in `#hatch-player`: App and
deployment ids, the shared runtime's files, the App's module, the grant, the
App's unary RPC methods, its Data API base and one theme per accent. When the
platform serves the page it writes the viewer's theme for the App over them
([Theme](#theme)). Its
`<meta name="hatch-package-build">` is written empty; whenever the platform
serves the page it fills in the App's activation counter, read with the live
deployment it serves, so a rollback (a new activation of an older page) names
its own build. The page and `player.css` are `private, no-cache` and the pinned `_deployments/` files
never carry the value, so nothing caches a stale one.

The player script loads the runtime from `/api/app-runtime/nsh/<version>/`
(no session needed: it is NSH's open-source runtime; `cache-control: public,
max-age=31536000, immutable`, precompressed when accepted), creates the
player, and runs the App's module with `linked: true`, the grant as JSON text
and `appId: dev.hatch.app.<app id>` (which scopes NSH storage per App; `x` and
`-` in the Hatch id are escaped as `x` plus two hex digits, so distinct ids
never share storage). A linked module imports NSH's facades by file, so the
page needs no import map and no blob script. The build fails when
`nsh package` writes a module that is not linked (its description lacks
`"linked": true`): that module imports NSH by bare names, which the page's
`script-src 'self'` cannot resolve, and the App would fail to start after a
ready deploy (longbridge/nsh#4085).

Code the App imports lazily (`import()`) is a chunk. `nsh package` moves the
`nsh/base` parts only chunks use (pickers, the editor, ...) out of the
engine into side modules (`nsh-<part>.<digest>.wasm`, runtime files); the
page config lists, per chunk, its side modules and fonts, and the player
loads them before the chunk runs (`prepareChunk`), as NSH's own page does.

The App's module, chunks and assets are loaded from
`/app/<slug>/embed/_deployments/<deployment id>/…`, which serves the page's
own deployment from its immutable artifact (`private, max-age=31536000,
immutable`, with the native CSP). A deployment activated while a player
starts or runs therefore cannot take those files away from it; the player
learns of the new deployment as "update available".

Trust model: NSH does not isolate an App from its page on the web, and the
page is same-origin with the platform, as a `web` App's page is. The CSP
narrows what the App can load or reach to the platform origin. Moving App
pages to their own origin is later work.

## Host bridge

A native App holds no credentials and no network grant. Its supported way to
reach the platform is `host.call(name, args)`, answered by the shell with its
own session. On the web this is not an isolation boundary: the NSH grant governs
NSH-managed requests, but the App runs in a page that is same-origin with the
platform (see the trust model above), so shells must not rely on the bridge to
authorize what web App code can reach. The grant is exactly these names, the
calls of [Files, links, the clipboard and
sharing](#files-links-the-clipboard-and-sharing) for the App itself, and the
prefix `hatch.native.<id>.*` of each native capability the App holds (see
[Native capabilities](#native-capabilities)):

| Name                    | Arguments                                                                                                         | Answer (`ok: true`)                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `hatch.rpc`             | `{ service, method, message }`: a unary method of the App's own proto; `message` is Connect JSON (any JSON value) | `{ message, header }`                                                                           |
| `hatch.data.query`      | `{ body }`: a Data API query                                                                                      | `{ result }`                                                                                    |
| `hatch.data.mutate`     | `{ body }`: `{ operations }`                                                                                      | `{ result }`                                                                                    |
| `hatch.data.events`     | `{ table, since }`                                                                                                | `{ events: [{ revision?, reset }] }`, possibly empty after a wait                               |
| `hatch.theme.get`       | `{}`                                                                                                              | `{ theme }` (NSH `cssVars`)                                                                     |
| `hatch.nav.setTitle`    | `{ title }` (string up to 256, or null)                                                                           | `{}`                                                                                            |
| `hatch.nav.setRoute`    | `{ route }`: raw fragment without `#`                                                                             | `{}`                                                                                            |
| `hatch.nav.open`        | `{ slug, route? }`; Hatch's apps refuse one off screen (`not_in_front`)                                           | `{}`                                                                                            |
| `hatch.native.supports` | `{}`                                                                                                              | `{ capabilities, offered, granted, catalogVersion, device }` (the first three empty on the web) |

An App with native widgets is also granted two widget reports
(`NATIVE_WIDGET_HOST_CALLS`), sent with `host.post` by `@hatch/app/widget`;
a package without native widgets declares neither, so the shells' call lists
are unchanged:

| Name                       | Arguments                                        | Answer (`ok: true`) |
| -------------------------- | ------------------------------------------------ | ------------------- |
| `hatch.widget.refreshable` | `{ supported }`: a refresh handler is registered | `{}`                |
| `hatch.widget.refreshed`   | `{ requestId, ok }`: a refresh finished          | `{}`                |

A shell that does not host widgets grants neither, and still opens such an
App: NSH allows only what both the package declares and the shell grants, so
a declared call the shell does not grant is never an error by itself (the
desktop crate's
`an_app_is_granted_its_bridge_and_the_capabilities_it_holds_only`). Only a
widget engine (`host.params.surface` is `widget:<id>`) posts the reports; on
the App's own surface `useWidgetRefresh` registers its handler without posting,
so a shell without widgets never refuses a call from an App session.

- Every handler answers with an envelope, `{ ok: true, ... }` or
  `{ ok: false, code, message }` with a Connect code name
  (`invalid_argument`, `not_found`, `unavailable`, ...), because a rejected
  host call reaches the App with its message only.
- Handlers validate every argument and reach only the App's own endpoints:
  `hatch.rpc` posts to `/api/app/<id>/rpc/<service>/<method>` and only for a
  unary method the deployment declared; the data calls go to
  `/api/app/<id>/data/*` with the deployment header.
- A call cannot be cancelled once sent; it ends with its answer or its
  `host.call` timeout. `hatch.data.events` waits up to 25 s for a change and
  answers `events: []` if none came, whether or not the App is shown (the Desk
  stops an App that waits in the background too long instead).
  `@hatch/app/native` treats an empty answer that comes
  back within a second (an empty proxy response) as a dropped stream, so the
  Data Table watch backs off before polling again.
- A page or backend of a superseded deployment keeps using the Data Tables
  while the live schema is the one it was built for. Otherwise the data calls
  answer 409 with `Hatch-Error-Code: ops.dataTable.clientStale`, and only
  loading the App again helps: the desk and the platform UI do so by
  themselves after a notice, and a page opened on its own reloads itself (SDK).
- Events the shell sends (`player.hostEvent` on the web): `hatch.theme`
  `{ theme }`, `hatch.nav` `{ route }`, `hatch.visibility` `{ visible }`,
  `hatch.update` `{}`, and on a widget surface `hatch.widget.units`
  `{ w, h }` (the widget's grid footprint changed) and
  `hatch.widget.refresh` `{ requestId }` (the user refreshed it). An App
  that holds `background-task` also gets `hatch.background-task`
  ([background-tasks.md](background-tasks.md#contract)), and one that holds
  `actions` gets `hatch.app-action` ([app-actions.md](app-actions.md#a-run)). NSH keeps an event (up to 256) until the App
  registers a listener for it, so one the shell sends while the App starts
  (an update notice, say) is delivered when the App subscribes; a navigation
  that arrives before the App starts becomes its start route instead.
- Start parameters (`host.params`): `{ route, platform?, deviceOS?,
  packageBuild?, theme?, surface?, units? }`. `theme` is the theme the shell
  has as it starts the App (what `hatch.theme.get` answers): `@hatch/ui` draws
  the first frame in it, so a dark theme does not start light. A native shell
  that has none yet, or an older one, leaves it out, and the App draws in its
  built-in theme until `hatch.theme.get` answers; the web player always leaves
  it out, because its page is written with the theme
  ([Theme](#theme)). `surface` is `app` (or absent) for the App, or
  `widget:<id>` for one of its native widgets, which `@hatch/ui`'s `mount`
  then renders alone; an engine with no window has `glance-action`
  ([glance.md](glance.md#taps)), `background-task`
  ([background-tasks.md](background-tasks.md#contract)) or `app-action`
  ([app-actions.md](app-actions.md#a-run)); `units` (`{ w, h }`) is a widget's grid footprint.
  The player takes `surface` from its page's `?surface=` (only `app` or
  `widget:<id>` with a valid id) and `units` from the surface's `init`.
  `packageBuild` is the build of the package the App runs (`packageBuild()`
  in `@hatch/app/native`): the package header's in the native shells, the
  page's `hatch-package-build` value in the web player, so both name the same
  number. A page deployed before the player passed it has none until the App
  is deployed again: its `player.js` is the one built with it. `platform` is
  `ios` or `android` when the web player runs inside the Mobile app (its
  WebView opens `/app/<slug>/embed/?platform=<os>`), and `macos` or
  `windows` inside the desktop app, whose web views load the page the same way.
  The player
  passes the value on (any other value is dropped). `@hatch/ui` takes that
  platform's look from it; NSH's own `platform.os` wins in a native NSH host,
  and a browser (phones and Macs included) keeps the web look. When the page
  names no platform, the player sets `deviceOS` to `android` if the browser's
  user agent says Android (a "desktop site" request does not). It is not a
  platform: the App keeps the web look, and `@hatch/ui` reads it only for
  keyboard habits, so the Composer's send button ends a composition there as on
  Android, where Gboard composes every word. A platform the page names always
  wins and `deviceOS` is then absent.

Apps do not call these names directly. `@hatch/app/native` wraps them:
`followShellTheme`, `initialRoute`, `setRoute`, `onNavigate`, `setTitle`,
`onVisibilityChange`, `onUpdateAvailable`, `openApp`, `native`
(`supports`, `call`), `nativeSupport`, `nativeSupports`,
`onGlanceAction`, `onAppAction`, `backgroundTasks`, `backgroundTaskStatus`
and `createAppDataClient` (the Data Table client over the bridge).
`@hatch/app/native/rpc` provides `createAppTransport()`, a Connect transport
using the JSON codec over `hatch.rpc`; its `stream` method fails with
`unimplemented`.

## Files, links, the clipboard and sharing

Every native App can have the user pick files, give the user a file, open a
link, copy a text and offer a text, a link or a file in the system's share
sheet. It is part of the base every App has: no catalog entry,
no declaration in the manifest, no grant, no consent and no dialog that asks.
`@hatch/app/native` offers it as `device`; NSH's own file, clipboard, URL
and share access stays off.

The shell does the work, and the App gets no more than it needs. It holds an
id of a file the user picked, never a path. It cannot name an address outside
its own webhook, holds no token, and cannot read the clipboard.

The calls (`NATIVE_DEVICE_CALLS`) are declared by every package and granted to
an App's own session only. A widget, the engine a background task or a glance
action starts, and any other engine without a window has none of them:
`hatch.native.supports` answers `device: []` there, and `['files', 'links',
'clipboard', 'share']` where the calls work, without `share` on a system that
has no share sheet. "Screen" in the table: refused with
`not_in_front` unless the user sees the App at that moment. Calls that wait
for the user or the network are sent without a timeout.

| Call                    | Arguments                                                                     | Answer (`ok: true`)                                                             | Screen |
| ----------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------ |
| `hatch.files.pick`      | `{ source: 'files' \| 'photos', types?, videos?, multiple? }`                 | `{ files: [{ id, name, size, type }] }`, empty when the user picks none         | yes    |
| `hatch.files.read`      | `{ id }`                                                                      | `{ content }` (base64)                                                          | no     |
| `hatch.files.upload`    | `{ transfer, id, path, method: 'POST' \| 'PUT' }`                             | `{ status, type, body }`                                                        | no     |
| `hatch.files.save`      | `{ transfer, path, name? }` or `{ transfer, name, type?, content }` (base64)  | `{ result: 'saved' \| 'cancelled' }`, or the backend's `{ status, type, body }` | yes    |
| `hatch.files.cancel`    | `{ transfer }`                                                                | `{}`, also for one that ended                                                   | no     |
| `hatch.files.release`   | `{ ids }`                                                                     | `{}`, also for unknown ids                                                      | no     |
| `hatch.links.open`      | `{ url }`                                                                     | `{}`                                                                            | yes    |
| `hatch.clipboard.write` | `{ text }`                                                                    | `{}`                                                                            | yes    |
| `hatch.share.open`      | `{ text?, url? }`, `{ transfer, id }`, or `transfer` and a file as for `save` | `{}` once the sheet shows, or the backend's `{ status, type, body }`            | yes    |

`transfer` is an id the App makes, so that a cancel can overtake the answer.
A cancel ends its transfer however soon it comes after the call, until a
phone's system picker asks the user where a saved file goes: that file is theirs
to place. The call then answers `saved` if they saved it, and `cancelled` as an
error (the SDK rejects with the signal's reason) if they did not.
The event `hatch.files.progress` `{ transfer, sent, total }` comes at most four
times a second for each upload, and once more when all of it is sent.

**On screen, and off it.** Picking, saving, opening a link, copying and sharing
need the App on screen, and one that has not shown yet does not count. Reading
and uploading what the user already picked does not: it goes on after the user
turned to something else, for as long as the App's session lives. An upload does
not keep a hidden App alive past the user's background minutes. So code that
runs on while the App is hidden (a timer, a `watch`, a handler of an event) can
send a picked file, but cannot save one, open a link, copy or share. A
background task that runs in the open App
([background-tasks.md](background-tasks.md)) is such code; one that runs in an
engine of its own can do none of it.

**Where a request goes.** `path` is a path of the App's own webhook, as with
[media](media.md) ("Where the token goes"): checked as it is written and once
more as the finished URL, which must be under `/api/app/<own id>/hook/`. No
redirect is followed, wherever it leads (`not_allowed`). An upload carries
`x-hatch-body: streamed` and the file's type
([app-webhooks.md](app-webhooks.md)). The backend's status reaches the App,
and the SDK rejects one outside 2xx with the code `refused`. A 401 ends no
session by itself: the shell asks `AuthService.GetStatus`. The shells run the
cases of `clients/phone-core/fixtures/media/addresses.json`.

**Links** are `http:` and `https:` with a host and without a user name before
it, `mailto:` and `tel:`, in printable ASCII and at most 8192 bytes; anything
else is `not_allowed`. The shells run the cases of
`clients/phone-core/fixtures/device/links.json`. They open in the system's browser
or the application for them, also a link to the instance. `openApp` opens
another App.

**Sharing.** A text, a link, both, or one file; only `http:` and `https:`
links by the same rules, anything else is `not_allowed`. The answer says that
the sheet shows, and nothing more: systems differ in what they tell, so an App
never hears whether or where the user shared. A file comes from what the user
picked, from the App's webhook or from what the App made, never from a path.
A file that comes from the backend is fetched first, and the App must still be
on screen when it is there. The client writes such a file to a folder of its
own among the system's temporary files, which no backup takes. One that never
reached the sheet is deleted at once, any other an hour after it did or when the
client next starts: whoever gets the file reads it when it likes.

| What                                                 | Limit                | Beyond it     |
| ---------------------------------------------------- | -------------------- | ------------- |
| A file the App reads, or makes itself                | 8 MiB                | `too_large`   |
| Files in one pick, and held by an App                | 50, 100              | `too_many`    |
| Uploads, saves and shared files under way for an App | 4 (the SDK queues)   | `too_many`    |
| The backend's answer to an upload, or its refusal    | 1 MiB                | `failed`      |
| Text for the clipboard, or to share                  | 262,144 UTF-16 units | `too_large`   |
| Text and link to share on Android                    | 100,000 UTF-16 units | `too_large`   |
| An upload of which the network takes no more         | 2 minutes            | `unavailable` |
| Silence of the backend                               | 6 minutes            | `unavailable` |

A file sent to the backend, or fetched from it to be saved or shared, has no
limit in the shell: the backend's
`verifyUpload` has one, and the platform's rules for a webhook apply.

A backend may refuse an upload before all of it is there. The platform takes
the rest then, so the App has the answer once the file is sent, on the desktop
at once. Someone in between who answers and takes no more, but keeps the
connection, leaves an upload standing. On the desktop the App has that answer at
once too. iOS tells the client of it only as the upload ends: the App gets the
status of a refusal after the two minutes, with an empty body. Android never
does: `unavailable`.

Other codes: `needs_touch` (the web, below), `busy` (a picker, a share sheet or
another dialog is open), `file_gone` (the file was released, belongs to another
session or can no longer be read), `no_handler` (nothing opens this link),
`cancelled` (the SDK rejects with the signal's reason), `invalid_argument` and
`failed`.

**Lifetime.** What the user picked belongs to one session of one App, and is
gone as it closes; its uploads, saves and files on their way to a share sheet
stop then. `release()` lets go of a
file earlier; an upload of it that runs goes on.

|                | iOS                     | Android                 | Mac and Windows                   | Web                                         |
| -------------- | ----------------------- | ----------------------- | --------------------------------- | ------------------------------------------- |
| Picking files  | the Files picker        | the system's documents  | the system's panel                | `<input type="file">`                       |
| Picking photos | the photo picker        | the photo picker        | the same, for pictures and videos | the same                                    |
| Saving         | the user picks a folder | the user picks a folder | the Downloads folder              | the browser's download                      |
| A link         | the app for it          | the app for it          | the application for it            | a new tab                                   |
| Sharing        | the share sheet         | the share sheet         | the system's share menu or window | `navigator.share`, where the browser has it |

- **Phones.** Neither picker needs a permission: the App sees only what the user
  picked. iOS gives a copy, and a photo that the camera keeps as HEIC comes as
  JPEG where the system can make one. Android reads the file where it is,
  copies only one whose size nobody knows, and gives a photo as it is kept,
  but its photo picker names it by a number (`21.png`). While a system picker
  is open the App counts as shown. An upload in the background goes on for as
  long as the system lets Hatch run: iOS stops it after about half a minute,
  Android may stop it with the app. It then ends with `unavailable`, or never
  answers because the App is gone. The same holds for a file on its way from
  the backend; one to save that is there waits for the user to come back. When Android ends Hatch while a picker is
  open, what the user picks there reaches nobody.
- **Desktop.** A picker goes away with its App, and when the App leaves the
  UI's page. A file is saved as a download of the UI is
  ([platform-ui-host.md](platform-ui-host.md), "Downloads"): under a number
  when the name is taken, in the folder only once it is whole. The App hears
  how it ended, not the user.
- **Web.** Browsers let a page open a picker, open a tab, copy or share only
  just after a press. `needs_touch` says that the press was missing or is too
  long ago, usually because the App loaded something first. `saved` means that
  the browser took the file; it does not say more. The browser holds the whole
  file meanwhile. Fetching a file from the backend needs a page served over
  https (or localhost): elsewhere saving with `path` answers
  `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` and says why.
- **Sharing.** On a phone a file goes to the share sheet as a copy, which
  signing out of its instance deletes too. A name without an ending gets that
  of the file's type, as for saving, where the system knows one for it: the `type` the App gave a file it made, or
  the `Content-Type` of the backend's answer. So `report` of `application/pdf`
  goes out as `report.pdf`. On Android the copy is readable for the app the
  user picks and for no other. Android's share sheet takes less text than the
  others, since the system hands it on in one message; a longer one goes as a
  file. On the Mac the menu hangs where
  the pointer is, and goes away with its App as a picker does. On Windows the
  window is the system's, and it can outlast the App: Hatch does not close it.
  In a browser `supports('share')` is true only where the page has
  `navigator.share`: Safari, Chrome and Edge on most systems, over https (or
  on localhost), not Firefox on a computer. Some browsers share no files, or
  only some kinds (`ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`): Chrome and Edge
  share common images, audio and video, PDF, CSV, plain text, HTML and CSS,
  and no archive, office document or JSON file. They go by both the ending of
  the name and the type; the player fills in a type that is missing. When
  fetching a file took longer than the press lasts, `needs_touch` says so: the
  App loads it first, and shares it at the next press.
- `types` is a help in the picker, not a promise; the App checks what it got.
  One type or ending that the device does not know makes it offer any file.
  `type` is what the system says, and systems differ: Android calls a CSV
  `text/comma-separated-values`.
- An App deployed before these calls existed does not declare them. Deploy it
  again to use them.

## Native capabilities

Device features (background tasks, a menu bar item, Live Activities, native
media, full screen, widgets, inbound device HTTP, shortcut actions, alarms,
health data) are native capabilities. Each is built once in the shells as a
generic feature; no App ever needs a shell build of its own.

- **Catalog.** `packages/hatch-manifest/src/native-capabilities.ts` defines
  the ids, their static params, which are sensitive, and the catalog version
  (`NATIVE_CAPABILITY_CATALOG_VERSION`, 1). The shells keep copies of the ids
  and version (`NativeCapabilities` in `HatchAppCore` and the Android core,
  `apps/catalog.rs` in the desktop host's core);
  `native-shell-host-calls.test.ts` keeps them equal. From the first release
  with the catalog on, ids and values are only ever added, with a new version.
- **Declaring.** `app.native` lists ids, or `{ id, params }`; a deploy
  rejects unknown ids, repeated ids, params outside the catalog and
  `app.native` in a `web` App. The normalized manifest keeps the list as
  `app.native` (`{ id, params }` entries); deployments get no new column and
  the compatibility version does not change. The signed package declares the
  base host calls plus `hatch.native.<id>.*` for each declared id, in that
  order: `nsh.json` (written by the build and by the CLI in a checkout) and
  `nativePackageCapabilities` both add them, and `hatch-nshpkg extract`
  refuses a package whose declaration differs. A CLI or Builder from before
  this change reads the manifest without `app.native`, so for an App that
  declares capabilities the platform refuses its package with
  `toolchain_mismatch` and asks to upgrade it.
- **Granting.** `app_native_grants` holds one row per App and capability
  (`params`, `granted_at`, `granted_by`: a user id or `agent`), deleted with
  the App. The App manage page, `hatch app native` and the
  `ListNativeGrants` / `GrantNativeCapability` / `RevokeNativeCapability`
  RPCs use one service (`src/server/apps/native/grants.ts`). A grant is in
  effect while the live deployment declares its capability, for the params
  both name: a partial overlap gives the shell only the overlapping values,
  and a grant that names param values none of which are declared (health
  granted `steps`, a deployment declaring only `sleep`) is `lapsed` and not
  in effect, so a shell never gets the capability with none of the values
  the grant named. Where the catalog says that a capability without values is
  the lesser access (`lessWithoutValues`: `device-http`, for who has the
  link), the grant goes on without them instead. Deploys never change rows, so a rollback that declares a
  capability again restores its grant.
- **Delivery.** `GetApp` reports the grants in effect as
  `frontend.nativeGrants` (`[{ capability, params }]`). Shells read it when
  they open the App and grant NSH the base calls plus the prefix of each
  granted capability (`media` also brings NSH's own `audio`); NSH allows only what both the package and the grant
  name, so an ungranted capability's calls fail in NSH with
  `ERR_ACCESS_DENIED` before reaching the shell. NSH fixes a grant when an
  engine starts, and engines outlive the views that show them: a grant change
  applies when a shell next starts the App's engine (an open while the App is
  not running, a reload, or a start after the shell stopped it), and an App
  already running keeps its grant until then. There is no pushed event, but
  an App's [server](device-http.md) does not outlast its grant: Hatch for Mac
  reads the grant again when the instance says that Apps changed, the iOS and
  Android apps every 50 seconds while there is a server. A missing or malformed field is no grant; the open fails only when `GetApp`
  itself fails.
- **Offering.** Each shell has the set of capabilities it implements: the
  native iOS client offers `background-task`
  ([background-tasks.md](background-tasks.md)), `health`
  ([health.md](health.md)), `media` ([media.md](media.md)), `widget` and
  `live-activity` on iOS 17 and later
  ([glance.md](glance.md#the-ios-client)), `actions` on iOS 17.2 and later
  ([app-actions.md](app-actions.md#the-ios-client)), `alarm` on
  iOS 26 and later ([alarms.md](alarms.md#ios)), and `device-http`
  ([device-http.md](device-http.md#on-ios)); the native Android client offers
  `background-task`, `media` ([media.md](media.md#on-android)), `widget` and
  `live-activity` ([glance.md](glance.md#android)), `alarm`
  ([alarms.md](alarms.md)), `actions`
  ([app-actions.md](app-actions.md#the-android-client)), `fullscreen`
  ([below](#full-screen)) and `device-http`
  ([device-http.md](device-http.md#on-android)); Hatch for Mac offers
  `menu-bar` ([glance.md](glance.md#the-macos-menu-bar)),
  `media` ([media.md](media.md#on-macos)), `fullscreen` and `device-http`
  ([device-http.md](device-http.md)); the other shells offer none yet.
  `hatch.native.supports` answers `capabilities` (offered and
  granted), `offered`, `granted` and `catalogVersion`; the web player offers
  none and answers no version. A capability call the shell does not offer
  answers `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`. A capability's native
  components register through a gate that renders an empty view in an App
  without the grant or a shell without the capability.
- **In the App.** `native.supports(id)` in `@hatch/app/native` is true only
  when both hold; `native.call(id, method, args)` fails with
  `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` without calling the shell when it is
  false, and reports a call NSH or the shell refused as not held or not
  offered the same way. Other failures reach the App as they are: a
  handler's own error, and an unknown method of a capability the App can
  use, which NSH refuses with `ERR_NSH_HOST_ERROR` before any shell code
  runs (every shell registers each method by its exact name; NSH has no
  prefix handlers).
- **Device consent.** Sensitive capabilities (`health`, `device-http`,
  `alarm`, and `media` when it declares `capture`) also need the consent of
  the device's user, per App and device: the shell asks before the App first
  uses the sensitive part, naming the App, and keeps a yes in
  `native-consent.json` in the signed-in account's directory. Consent belongs
  to the device user of that account: signing out deletes it with the
  account's data, and after another account signs in the shell asks again.
  The consent scope is the capability's params (`media`: its `capture`
  values; `health`: the types this client knows, on Android those its store
  has, as the question names no other); a wider scope asks again.
  - `HostBridge` checks it before any handler of a sensitive capability; a
    handler names the methods that need none (`withoutConsent`). Without
    consent a call answers `not_consented`.
  - A no is not kept, but the same run of the App is refused without asking
    again. One question at a time: calls made meanwhile share what comes of
    it, also when it goes unanswered.
  - The user is asked only while the App itself is on screen. An App off
    screen (where it may run a background task) and a Desk widget's engine
    never ask: they may use what the user allowed before, and get
    `not_in_front` otherwise, as does a call whose question went away
    unanswered. A Desk widget has no `health` at all. An engine with no
    window never asks either. It holds a
    sensitive capability only where the grant and the user's consent on this
    device exist already, and only for what it was started for: on a Mac to
    start the App's [server](device-http.md#starting-again-with-hatch) again.
  - The App chooses the moment of the question and can draw over it, so an
    answer counts only once the question had the focus for a second without a
    break (`SteadyFocus`), counted anew each time something covered it; until
    then its buttons are off, and Back closes it unanswered. It closes
    unanswered as the App leaves the screen, too. This holds for every sensitive capability, on every shell.
  - Withdrawing it, or the end of the App's grant or of the App, tells the
    capability, which clears what it kept for the App; a later grant asks
    again. A device that did not hear of the end before the App was granted
    it again knows of no end, and does not ask.
  - Every shell runs the cases of
    `clients/phone-core/fixtures/native-consent/gate.json`. The Android and
    iOS clients ask for [alarms](alarms.md) and
    [health data](health.md), naming each type, and Hatch for Mac and both
    clients for the [server](device-http.md) an App has there. The user withdraws a consent
    in Me, "App permissions"
    ([platform-ui-host.md](platform-ui-host.md), `consents.list`).

### Full screen

An App with `fullscreen` can fill the screen, without the shell around it
and the system's bars. The way out belongs to the shell, not to the App.

| Call or event                   | What it is                                       |
| ------------------------------- | ------------------------------------------------ |
| `hatch.native.fullscreen.enter` | Enters it; answers once the App fills the screen |
| `hatch.native.fullscreen.exit`  | Leaves it; no error when the App is not in it    |
| `hatch.fullscreen` `{ active }` | The App entered or left it, whoever ended it     |

On every shell the event with `active: true` comes before the answer of
`enter`, so an App that waited for the answer finds its state right. `enter`
called again while the App is full screen answers without an event.

`@hatch/app/native/fullscreen` wraps them (`enter`, `exit`, `onChange`).
`enter` is refused with:

- `needs_touch`: the user did not touch the App in the last five seconds, or
  not since they last left its full screen. Without the second half an App
  could go back in each time and hold the user there. A key pressed in the App
  is a touch too. A screen reader's press is not: NSH runs it inside its own
  view, and the shell hears nothing. So while one runs no touch is needed,
  but the App may not enter in the five seconds after its full screen ended.
  Every shell that offers it runs the cases of
  `clients/phone-core/fixtures/fullscreen/enter.json`.
- `not_in_front`: the App is not on screen, or a dialog is over it: one of the
  system's or the shell's, and on a phone any dialog, the App's own too. On a
  Mac a dialog of `@hatch/ui` is part of the App's view and stays with it.
- `failed`: the system did not make the change, or full screen ended before it
  was complete.

The shell moves the App's view into a layer of its own above the platform
UI, and puts it back as full screen ends; the App keeps running. The host tells
the platform UI that it is covered (`hatch.host.covered`,
[platform-ui-host.md](platform-ui-host.md)), so that it takes nothing under the
App for read; leaving does not depend on the UI, and works also when it does
not answer.

It ends when the App calls `exit`, the user leaves, the App's session ends,
the page the App was opened on goes away, or, on a phone, the client goes to
the background, the device locks, the shell shows a dialog of its own (a
consent, for example) or a link or a tapped widget opens a page in Hatch. It does not come back by itself.

On a desktop the platform UI under the App may lay itself out for the new
width, and make the App's surface anew under another view id. So a session
whose surface goes away keeps the full screen for one second; attached to
another one by then, it stays, and lands in the one that is there as it leaves.

In Hatch for Mac the App fills the window, which becomes full screen the
system's way, with its animation and in a space of its own. Hatch for Windows
does not offer it yet.

- A touch is a press or a key in the App's view or in a popover or menu of its
  own. A release counts where its press did, and a shortcut the menu bar
  takes and Esc do not count. A popover of the platform UI's is not the App's,
  except where the App has the whole window (the application of one App): NSH
  does not say whose a popover is, and the host tells by where the App's view
  begins.

- Esc leaves it, before the App, its dialogs and its menus hear of it, whether
  or not the App answers. The input method takes Esc first while it has text
  that is not entered yet, and so does a dialog of the host's own.
- So do the green button, "Exit Full Screen" and closing the window, and
  anything the user does in Hatch that is about its page: a command of the
  menu, a `hatch:` link, a menu bar action that opens an App.
- It does not end as the user goes to another app or space.
- On each entry the host names the App and says how to leave, for three
  seconds and to a screen reader. The words are in a window of their own, over
  the App's popovers and menus, and take no press.
- The window ignores what it is asked while AppKit says that a change of it
  ended, so the host asks for the next change a turn later. One that cannot
  leave full screen as the user closes it closes all the same.
- The platform UI's views are hidden meanwhile, from the pointer, the
  keyboard and screen readers too. A dialog the host shows because of
  something the user did is over the App; one nobody asked for (an update) waits.
- A window the user made full screen before the App did stays so.

On Android:

- A touch is a finger or a key that goes down in the App's view, and the same
  one as it is released. One that went down elsewhere is not, nor are the
  device's own keys (back, volume). A finger in a dialog of the App's or in a
  system menu it opens counts too, from Android 10 on: they have windows of
  their own, which the client tells by the context the App's engine was made
  with (`AppWindows`).
  A finger in the system's alert (NSH's `AlertDialog`, the confirmations of
  `@hatch/ui`) does not: NSH makes it with the activity, as it makes the
  platform UI's, and nothing says whose it is. An App that enters from one
  gets `needs_touch` when it was open for more than five seconds.
- An App that closes its dialog and enters at once is not refused: `enter`
  waits up to a second for the dialog to go.
- Back leaves it, by gesture, button or key, before the App hears of it; so
  does swiping the system's bars back in. While the bars are hidden the
  system takes the first swipe from an edge, a back gesture too, as asking
  for them. The shell hides them in the system's default way
  (`BEHAVIOR_DEFAULT`), in which it hears of that and leaves at once; in the
  transient way it would not, and the user would have to go back twice.
  With the on-screen keyboard up, a back button or key closes that first.
- On each entry a note of the shell's own names the App and says how to
  leave. Its time runs only while it can be read: the first time a client
  hides the bars the system covers it with an explanation of its own.
- NSH draws an App's dialogs and menus in windows of their own. In full
  screen as outside it they get back first, and may be over the note. An App
  that opens one again and again can keep the user from the page below, but
  not from Home or the recent apps.
- The platform UI's dialogs are such windows too and stay above the App;
  what it draws in its own view is covered.

NSH's own `statusBar` prop does nothing in an App: it needs a grant of NSH's
that Hatch never gives, and a page that asks to hide the bar keeps it.

## Surface channel

`AppSurface` (`src/components/desk/app-surface.tsx`) keeps reading a `web`
App's frame directly. For a frame whose document has the native meta tag it
posts `{ protocol: 'hatch.app-surface/1', type: 'connect' }` with a
`MessagePort` to the frame's window on the platform origin, and both sides
then use only that port (`sdk-internal/app/src/native-surface.ts`):

- surface to player: `init { route, accent, themeKey, visible, units? }` first,
  then `navigate { route }`, `theme { accent, themeKey }`, `visibility { visible }`,
  `update-available` (when a deployment of the App named in `hello`, other
  than its `deploymentId`, is activated), `may-open { allowed }` (whether
  `hatch.nav.open` is answered or refused with `not_in_front`; only the NSH web
  UI says it, and without it every call is answered), and for a widget
  `widget-units { w, h }` and `widget-refresh { requestId }`;
- player to surface: `hello { appId, deploymentId }`, `route { route }`,
  `title { title }`, `open { slug, route }`, `started` (the App's module
  ran), `failed { message }` (it could not start), `stopped { message }` (its
  engine panicked later; an error a running App did not catch is not told, as
  the App goes on), and for a widget
  `widget-refreshable { supported }` and `widget-refreshed { requestId, ok }`.

The Desk's native widget cards use the same channel
(`src/components/dashboard/native-widget-frame.ts`): each card's frame loads
`/app/<slug>/embed/?surface=widget:<id>`, sends `init` with the card's units
and `widget-units` when they change, offers a refresh only after
`widget-refreshable { supported: true }` and shows it running until the
matching `widget-refreshed`. A card loads its frame only while it is on screen
and the page is visible, and unloads it 1.5 s after it leaves, so only shown
widgets run engines; each return starts a new frame, as does a new player page
(a reload, or the App's slug changed), which drops a refresh the old one was
running. Renaming a slug publishes `dashboards.updated`, so an open desk reads
the new address before its widgets restart at the old one, which no longer
resolves. A frame that reports neither `started` nor `failed` within 30 s of
loading shows the card's error and its Try again; after `failed` or `stopped` a
frame stays failed. Units that change before the App runs become its launch `units`, and a
change while it starts is sent once it has; the units go up to the Desk's 12
columns and 100 rows. The player grants the widget reports only on a widget
surface, as the shells do. The player page of a widget surface is transparent
and the widget's root draws no background or padding: the card draws them, and
the frame keeps the page's light color scheme so a dark Desk gives it no opaque
backdrop. The web widget script route, `GET /api/app/<app>/widget/<id>.js`,
answers 409 for a native widget, which has no script.

The player mirrors the route into its own fragment and the title into its
document, so a reload or another reader still finds them. Opened directly
(no surface within 3 s), the player starts from its fragment and the theme its
page was served with. "Update available" is sent when a platform
`app.deployment.activated` event names another deployment of the App than
the one in the frame.

## The desktop app

The desktop app for macOS and Windows (`clients/desktop`) shows the platform
UI of the instance and runs a `native` App in an NSH view of its own, not in
the web player. The platform UI opens the App (`docs/platform-ui-host.md`,
"App sessions"); the app downloads the live package with `GetAppPackage` and
the trust material with `GetAppRuntimeTrust`
(`clients/desktop/crates/core/src/apps/packages.rs`), verifies the package
with `nsh-package` against a trust store it keeps per instance (the
instance's roots and newest revocation list, the highest build accepted per
App; `crates/core/src/trust.rs`), checks it is signed for
`dev.hatch.app.<id>` of the App that was opened, and runs the verified bundle
with a grant of exactly the host calls above plus the prefixes of the native
capabilities the App holds (`apps/catalog.rs`). NSH gives an App what it
declared when the host grants nothing, so the grant is always explicit.

It answers the host calls itself (`apps/bridge.rs`), with its own session,
under the same rules as the player, scoped to the App's id and the
deployment the package names. It has no list of the App's unary methods:
`hatch.rpc` checks the names and posts to the App's own RPC path, and the
backend refuses a method it does not serve. The Desk's native widgets run the
same way, each in an engine of its own that may also make the widget reports.
`platform.os` is `macos` or `windows`. On Windows a widget's root draws the
card's background itself (`WIDGET_ROOT`, `sdk-internal/ui/src/core/mount.tsx`):
an NSH view in another program is opaque there, and white, since `nsh.json`
pins `appearance` to light under a dark theme too.

## Theme

`nshThemeFor(resolved)` (`src/server/apps/native/nsh-theme.ts`) turns a
user's resolved theme into the theme every shell applies: the UI library's
own complete theme when a definition in `NATIVE_APP_SDK_DEFINITIONS` provides
`nsh.resolvedTheme` (or, for the built-in `desk`, `nsh.theme(accent)`),
otherwise the shadcn tokens filled from the resolved theme. NSH applies the
`light` block as the theme, so a dark theme's values go there too, and every
theme names the same tokens (`setTheme` replaces the whole theme).

`nsh.json` and a deployment's player page hold `desk` with each accent. When
the platform serves the page it writes the viewer's theme for the App into
`#hatch-player` (`theme { key, theme }`, and the same theme under every
accent), and the page's ground into `player.css`
(`src/server/apps/native/viewer-theme.ts`), so the first frame is already
right. The player then reads `GET /api/theme/native?app=<App id>`: it runs on
the platform's origin, so the request carries the user's session (on the
phone, the surface handoff's), and without one the route answers the default
`desk`. No client follows the device's light or dark setting. `init` and `theme`
messages carry a `themeKey` that changes with the resolved theme. The player
asks again when the surface reports a change and, when it runs alone (the
mobile app's WebView), when the page returns to the foreground, and pushes
`hatch.theme` when the answer differs. A refresh the platform does not answer
is retried after 1, 4 and 15 seconds, and again whenever the App is shown. So `hatch theme set --accent teal` or
`--theme desk-dark` restyles open Apps without a redeploy.

### The theme of one App

A user can give a `native` App a theme, an accent or both of its own
(`user_app_themes`; the App's Manage page, `hatch theme set --app`). It is
personal: other users see their own. What the App draws (`appState` in
`src/server/theme-settings.ts`):

- a theme chosen: that theme, with the App's accent, or with the theme's own
  primary when the App has none;
- only an accent chosen: the user's active theme with that accent, also after
  they change their active theme;
- nothing chosen: the user's active theme and accent.

An accent that does not read on the theme is refused when it is chosen, and not
drawn when the theme changes under it later. A chosen custom theme that is no
longer valid is kept but not drawn until it is fixed. A custom theme its deleter
gave a live App of theirs cannot be deleted; other users' Apps fall back.

`GET /api/theme/native?app=<App id>` answers that App's theme for the viewer,
as `{ appearance, key, theme }`: `key` changes with anything the App would draw.
An App that is unknown, `web` or without a setting gets the user's own
theme, as a request without `app` does. A change publishes `theme.updated` with
`appId`, to that user's clients only; `accent` in it stays the platform's.

On the web, the App's window and its widget cards are drawn in the App's theme
too (`src/ui/theme/app-theme.tsx`). They open once the user's App themes are
known, so nothing shows in the platform's theme first. Menus and tooltips, which
open over the whole page, keep the platform's. A `web` widget of a `native` App
draws its own page and takes no theme. On a phone, where the App in front is
the whole page, `<meta name="theme-color">` is the App's too.

Deployments made before Apps had themes keep their `player.js`, which asks
without `app` and starts from `themes[accent]`. They need no redeploy: the
served page holds the App's theme under every accent, and the platform finds the
App from the request's `Referer` (`/app/<slug>/embed/`), which the page's
`Referrer-Policy: same-origin` makes the browser send. What remains: where
something strips `Referer`, such a player goes back to the user's platform
theme after its first frame; and one deployed before themes became data follows
only the accent the page passes, so it starts right but takes a later change of
its App's theme on its next load. Deploying the App again removes both.

### Themes in the native hosts

The hosts in `clients/` and the platform UI in `packages/hatch-platform-ui`
draw each native App in its theme too. `clients/desktop/crates/core/src/host/themes.rs`
and `EngineThemes` in the iOS and Android shells do the same:

- **Read per App.** An App's session, and each engine of its native Desk
  widgets, is drawn in `/api/theme/native?app=<App id>`, read with the user's
  token while the package is checked; widgets that start together share a read.
  `hatch.theme.get` answers the theme kept last at once and waits only while
  there is none; an App whose theme does not read gets the user's. The
  platform UI's own engine reads without `app`. An older platform ignores the
  parameter and answers the user's theme.
- **First frame.** What an App has not drawn yet shows the theme's
  `background`. The last answer is kept per App in the account's directory
  (`.themes/<App id>.json`) for the next start, and goes with it at sign-out.
  When the user's own theme changes, the answers kept for Apps that do not run
  go: most Apps follow it, and none starts in the old one. After any other
  change that names no App they are read again.
- **Around the App.** Each bar goes by what lies under it. The platform UI says
  when that is an App with a theme of its own (`hatch.host.theme.shown`,
  `docs/platform-ui-host.md`): not beside its sidebar or list, nor under its
  tabs or an announcement. Then the status bar, and a desktop window with its
  title bar, go with that App's theme. Android's navigation bar lies on the
  platform UI's own bottom bar and stays in the user's. The platform UI draws the App's title
  bar, loading and error screens and widget cards in it
  (`app/screens/app-themes-state.ts`). Menus, dialogs and messages, and the
  list of Apps beside an open one, keep the user's.
- **Changes.** The desktop follows `/api/events`: `theme.updated` with `appId`
  reads that App's theme again; without it, and on `themes.updated`, the
  user's and every running App's, since an App may follow the user's theme in
  part. A phone follows no events of its own: on `hatch.host.theme.changed`,
  which the platform UI posts when the events it follows say so, it reads all of
  them. So does every host when it comes back to the foreground.
  A session is sent `hatch.theme` only when its App's `key` changed.
- **Glance widgets and Live Activities** take their colors from
  `ThemeService.GetTheme` with `resolve`, and for an App listed in
  `ListAppThemes` from `GetAppTheme`. That one refuses (`CONFLICT`) an App that
  is not `native` any more: it takes the user's theme. A change shows with the
  next read of the glances.
- **The app made for one App** is drawn in that App's theme as a whole, the
  platform UI's own screens included: its engine reads with `app`. Before a
  sign-in it has the built-in theme.
- **The browser** (`clients/web`): the player in each frame reads its App's
  theme itself; the host tells it when to read again.

The setting is on the App's page (`app/screens/AppTheme.tsx`), over
`GetAppTheme`, `SetAppTheme` and `ResetAppTheme`.
