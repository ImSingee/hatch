# The two web UIs

An instance serves two web UIs at the same addresses, over the same server,
data and session:

> Do not choose the NSH UI yet: until it can use the browser's session (phase
> 11.1b), `HATCH_WEB_UI=nsh` and `?web-ui=nsh` end at "Could not start".
> `?web-ui=react` leads back.

- **React** (`src/`), the default;
- **NSH**: the platform UI of the native apps (`packages/hatch-platform-ui`)
  in NSH's web player, with the page host of `clients/web`.

> The NSH web UI is not finished. The platform UI does not take the browser's
> session (`token: null`) yet, so for now its page starts and cannot sign in.

## Which one a browser gets

`src/server/web-ui.ts` decides for every page request. The first rule that
fits wins:

1. An address that is no page of the signed-in web UI (an endpoint, `/login`,
   `/cli`, `/mobile`, `/s/<slug>`, an App's `embed`) answers as ever.
2. `?web-ui=react` or `?web-ui=nsh` keeps the browser's choice for a year in
   the cookie `hatch_web_ui`, and `?web-ui=default` forgets it. All three lead
   to the same address without the parameter. When another site leads there,
   the parameter goes as well but nothing is kept. An address a page asks for
   as a picture, a frame or data is no page the user opened: it has no effect.
3. A page the platform UI has no screen for (Settings, an App's Manage) is
   React's. `nshShows` in `src/web-ui.ts` says which, through the platform
   UI's own `pagePlace`: there is no second list.
4. The browser's choice.
5. `HATCH_WEB_UI`: `react` or `nsh`, read when the server starts. Unset or
   empty is `react`; another value stops the start.

A frame never gets the NSH UI, and without `dist/platform-ui/web` every page
is React's (the server says so once in its log).

The choice belongs to one browser and the default to the deployment, so
neither has a setting, a database field or a CLI command.

**Between the two.** NSH leaves for a page of React's with a normal page load.
React's router follows links inside its page, so when the choice is NSH the
server marks React's page (`<html data-web-ui="nsh">`) and the root route
loads the platform UI's screens from the server (`leaveForNsh`). Crossing over
closes the Apps open in the tab.

**Installed apps** open some of these pages in a web view that signs in
through `/api/auth/handoffs/consume`. That answer also chooses React for the
view: they draw the platform UI themselves.

## Build and files

`pnpm build:platform-ui` also makes `dist/platform-ui/web/`
(`scripts/build-platform-ui-web.ts`): `index.html`, and in `files/` everything
it loads, from `/api/platform-ui/<file>`. The build fails when a file is not
named by its content or `nsh package` writes another page than expected.

- Both UIs' pages are sent with `Cache-Control: private, no-cache` and
  `Vary: Cookie, Accept-Encoding`, as one address has two answers. The files
  are `immutable`; a file of an older build is a 404, never a page.
- The NSH page's Content Security Policy lets the page load only from the
  instance's own origin, so pictures from other sites in answers do not show.
  An App's frame may go to another site, as in the React UI. In both, that site
  cannot lead back to the App by itself: the browser keeps the session cookie
  (`SameSite=Lax`) from a frame another site navigates, and the App's page
  answers 401, which stays in the frame until the App is closed.
- The page is drawn before anything it loads is there: its first script
  (`clients/web/src/boot.ts`), which draws the theme this browser showed last,
  and its styles lie in the page, allowed by their hashes.
- "Open the classic version" (`?web-ui=react`) appears when the page's files or
  the engine have not loaded after ten seconds, or at once when they fail to.
  The UI's own "Could not start" screen, for a failure after that, does not
  have it yet: there the parameter leads back.

In development, run `pnpm build:platform-ui` once and open
`/?web-ui=nsh`; run it again after a change to the platform UI.
