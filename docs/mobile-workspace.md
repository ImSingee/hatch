# Mobile workspace integration

Use the public Connect endpoint at `/api/rpc` with a Better Auth session Bearer
credential. `WorkspaceService.GetWorkspace({})` also accepts a same-origin browser
session cookie. API keys and Run credentials cannot read this interactive view;
explicit invalid credentials never fall back to a cookie.

The response contains:

- `dashboards`: all Dashboard summaries, including unpinned entries, ordered by
  `sortOrder` then `createdAt`, both ascending. Each has `id`, `name`,
  `description`, `pinned`, and `autoRefreshSeconds` (zero disables refresh).
- `appPins`: ordered by `sortOrder` then `createdAt`, both ascending. Preserve the
  array and key entries by pin `id`, not `appId`: the same App may have several
  labels and destinations. Each entry carries `appId`, `appSlug`, `label`, and
  `entryHash`. The hash has no leading `#`; an empty value opens the App root.
  Use the slug for `/app/:appSlug` and retain the entry hash when navigating.
  Archived Apps are excluded. Dashboard and App-pin projections share
  read functions with the web UI. On an empty instance, both web and native reuse
  the existing idempotent `default` / `My Dashboard` initialization. Rejected
  requests do not initialize it. This is a single-tenant shared workspace, not
  per-user resource ownership.

The phone clients (`clients/ios`, `clients/android`) run the platform UI
(`docs/platform-ui-host.md`), which reads this workspace and shows a widget
through `/mobile/widget/:dashboardId/:placementId`. The dashboard canvas below
(`/mobile/dashboard/:dashboardId`) is what the phone app of 0.1.7 and earlier
shows; it stays for the phones that still run it.

## App icons

`ListApps` and `GetApp` return `iconPath` for an App with a stored icon. Append
`&size=64`, `128` or `256` and request it from the instance with the session in
an `Authorization: Bearer` header; never put the credential in the address. For
an App without `iconPath`, or an icon that fails to load, show the monogram:
the first character of the name on a `tiles` colour chosen by the same hash of
the id as the web `AppGlyph`, so an App has one tint everywhere.

## Browser session and dashboard canvas

The merged authentication contract is resource-independent:

1. Call `AuthService.CreateHandoff({})` with the existing user session.
2. In a fresh browser/WebView, POST a form containing only `ticket` to the
   response `url`. Never put the ticket or session token in a URL.
   Android's WebView sends this native POST with `Origin: null` and
   `Sec-Fetch-Site: none` (no initiating page). The consume endpoint accepts
   exactly that browser-initiated navigation; issuing a ticket and completing
   sign-in keep the strict origin check.
3. Wait for the response's exact `completionUrl` to load successfully. This
   establishes the original session as an HttpOnly cookie.
4. Navigate within that same browser to `/mobile/dashboard/:dashboardId`, using
   an encoded ID from `GetWorkspace`. Ordinary web navigation continues to use
   `/dashboard/:dashboardId`.

The mobile route is outside the web navigation shell. It uses the existing
Dashboard widget runtime, disables layout editing, supports manual and configured
automatic widget refresh, and includes loading, retry and empty states. The route
checks the session and the underlying server functions independently enforce
session authentication. Missing Dashboard IDs show a retryable error.

Do not call `WorkspaceService.CreateDashboardHandoff`; this service has no such
method. Mobile clients from the earlier branch must replace that call with the
four-step generic handoff sequence above. No new handoff target or arbitrary URL
parameter is introduced. Session revocation, ticket replay and origin checks
remain owned by the shared AuthService implementation.

## Dashboard refresh settings

`WorkspaceService.SetDashboardAutoRefresh({ id, seconds })` saves the same
Dashboard preference used by the web UI and returns `{ seconds }`. It requires a
valid user session, rejects missing Dashboard IDs, and accepts whole seconds from
0 to 3600. Zero disables automatic refresh. API keys, Run credentials and hostile
origins are rejected before any write.

The shared `REFRESH_PRESETS` exported by `@hatch/platform-api` supplies both web
and native controls: Off, 5s, 10s, 30s, 1m, 5m, 15m, 30m and 1h. Unlike local tab
preferences, this setting belongs to the Dashboard and is shared across clients.
The web setter and public RPC use the same persistence function.

For the mobile canvas, the native host owns manual refresh controls and timer
lifetime. The canvas has no automatic timer or platform refresh buttons. Native
refresh commands address the currently displayed Dashboard and use the existing
widget refresh protocol; they do not reload authentication or transmit credentials.

In native-host mode, each widget's Open app action is a document link. The native
WebView intercepts its load request and opens the App in the native stack without
moving the canvas router or history. Ordinary web Dashboard navigation is unchanged.

Deploy this Platform change together with a native client that owns refresh controls
and scheduling. Older native clients that depend on the canvas's web refresh button
or timer lose those controls until updated. There are no database migrations,
environment changes, or App/Workflow compatibility version changes.
