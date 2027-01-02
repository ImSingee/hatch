# Hatch for the web

The host of the platform UI (`packages/hatch-platform-ui`) in a browser page.
NSH's web player runs the UI; this module answers its `hatch.host.*` calls,
as the iOS, Android and desktop hosts do in their shells. The contract is
[`docs/platform-ui-host.md`](../../docs/platform-ui-host.md); its types and
constants are imported from the UI's `app/host/contract.ts`.

The instance serves it to browsers that choose it; the others get the React
UI in `src/` ([`docs/web-ui.md`](../../docs/web-ui.md)).

## Build

```bash
pnpm exec tsx clients/web/scripts/build.ts [out]
```

It writes `src/host.ts` as one ES module, the `web.host` of the `nsh.json`
that `nsh package --target web` reads. `pnpm build:platform-ui` does this and
builds the whole page (`scripts/build-platform-ui-web.ts`), with `src/boot.ts`
and `src/page.css` for its first paint.

## What differs from the native hosts

- **Session.** The browser holds it as a cookie scripts cannot read, so
  `session.get` answers `token: null`: the UI sends its requests to its own
  origin without an `Authorization` header. Only the instance ends a session.
  After a refused request, on coming back to the tab (at most every 30
  seconds) and when another tab, with either web UI, signed in or out (Better
  Auth's `better-auth.message` entry of the local storage), the host asks
  `AuthService/GetStatus` who is signed in. Only a 401 with `unauthenticated`
  means nobody; any other failure leaves the page as it is. Nobody: `/login`, which leads back
  here. Somebody else: the page loads again.
- **Apps** run in same-origin frames, which lie inside the UI's own view, so
  menus and dialogs lie above them. A press inside a frame is repeated on the
  page, or an open menu would not close; so is the UI's own shortcut (⌘K), which
  the App then does not get, unless its manifest reserves it. A native App talks
  over the port of `sdk-internal/app/src/native-surface.ts`; a web App's route
  and title are read from its page. The UI hears of each route (`apps.route`)
  and keeps it in the page's address. A web App may lead its frame anywhere, as
  in the React UI: only what the instance answers when the host loads it can end
  it, and when it does not load at all, the frame shows what the browser says.
- **Loading the page again** leaves an App's own steps in the tab's history
  without a frame, and Back does nothing on them. The page passes them by as it
  starts (`src/app-steps.ts`), and the UI writes up to ten entries of its own in
  their place. Where Forward still leads to another page, those would take its
  place, so Back leaves the App at once there. Needs the Navigation API.
- **Moving a frame** loads it again, except in browsers with `moveBefore`
  (Chrome 133, Firefox 144). There, an App that no view shows goes on unseen.
  Elsewhere (Safari) an App starts in the first view that shows it, and starts
  again, at the route it was on, each time another view takes it: also after
  the user looked at another App in the same pane. What it held only in memory
  is gone then.
- **Signing out** ends the session on the instance first, and only then the
  Apps: a page cannot forget the cookie itself, so without the instance's
  answer (20 seconds) the user stays signed in (`signedOut: false`) with
  everything still running. The other tabs leave too. What the UI and web Apps
  keep in the browser's storage stays, as with the React UI; the UI's own
  entries are kept per user.
- **Web widgets** run in the instance's page for one widget
  (`/mobile/widget/<dashboard>/<placement>`): the host lists `widgets.web`,
  and `apps.open` names the dashboard (`widget.dashboardId`).
- **Links.** Pages of the platform that the UI has no screen for load in this
  tab (the host does not list `pages`); everything else opens a new one.
  Browsers open a tab only while a press is fresh: otherwise the answer is
  `opened: false`. The address this page itself was loaded from is never
  loaded again, which would not end.
- **Finding and selecting in a chat** (`src/chat/`). The page holds only the
  messages near the screen. The others lie in it as text with
  `hidden="until-found"`, which "Find in page" meets and a screen reader does
  not read; the chat then scrolls to the message (Chrome 102, Firefox 139,
  Safari 26.2; older ones find what is on screen). A selection over several
  messages is the host's own (`CSS.highlights`), as is Copy of it. One within a
  message, one by touch, and every one in a browser without highlights is the
  browser's.
- **Not here**: push, the camera, instances, licences, consents and
  applications of single Apps. These belong to a device or an installed host.
  The UI hides what the host does not list.

The platform UI tells the user of a new deployment of an App that runs, and
loads one whose Data Tables changed again (`screens/app-updates.ts`); the host
does not follow the platform's events itself.

## Tests

`pnpm test:browser clients/web` runs the host against stand-ins for the player
and the frames, in Chromium.
