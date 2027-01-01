# The two web UIs

An instance serves two web UIs at the same addresses, over the same server,
data and session:

- **NSH**, the default: the platform UI of the native apps
  (`packages/hatch-platform-ui`) in NSH's web player, with the page host of
  `clients/web`;
- **React** (`src/`), the web UI before it, still complete.

## Going back to React

- **One browser**: open any page with `?web-ui=react` once, such as
  `https://hatch.example/?web-ui=react`. The browser keeps that for a year;
  `?web-ui=default` gives it the instance's default again.
- **The whole instance**: set `HATCH_WEB_UI=react` and restart the platform
  (with Docker Compose, in `.env`, then `docker compose up -d`). A browser that
  chose NSH itself keeps it.

Both change only what is shown: the data and the sessions are the same.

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
3. A page the platform UI has no screen for (an App's tasks,
   adding a passkey) is React's. `nshShows` in `src/web-ui.ts` says which,
   through the platform UI's own `hasScreen`: there is no second list.
4. The browser's choice.
5. `HATCH_WEB_UI`: `nsh` or `react`, read when the server starts. Unset or
   empty is `nsh`; another value stops the start.

A frame never gets the NSH UI, and without `dist/platform-ui/web` every page
is React's (the server says so once in its log).

The choice belongs to one browser and the default to the deployment, so
neither has a setting, a database field or a CLI command.

## What the NSH UI does in a page

- **Session.** The browser's cookie, as for React (`token: null` in
  `docs/platform-ui-host.md`).
- **Address.** The page starts with what its address names, and keeps the
  address of what is on screen: a dashboard, a chat, an App with its own route
  (`/app/<slug>#<route>`), its tasks and their runs, the runs of all
  Apps, a section (`app/screens/page-address.ts`). Another screen adds an
  entry to the history; an App's own steps already have theirs in the tab's
  history (after a reload the page writes them again:
  `clients/web/README.md`), and an App that is renamed keeps its entry. A page
  whose screen is loaded when it is shown says its address where it is
  pushed, not in that screen (`Me.tsx`): said later, it adds a second entry
  and Forward leads nowhere. A step of the browser's adds none: NSH takes the
  page away inside `popstate`, or 300 ms later where pages slide, and until
  then what shows is not what the entry names (`STEP_MS`). A page the
  user opened from another section lies over that section's list, which they
  never saw: Back from it, the browser's and the page's own, leads to the page
  they came from, not to the list.
  Forward has limits: it does not lead again to a page that was opened from a
  menu; it leads one page deep into an App's details and tasks, not to the
  pages opened from there; the page it leads to has only the section's list
  under it, so Back from there passes over the pages that lay between: it leads
  to that list, or to the other section the user came from; and it leads
  nowhere after Back to a page that lies deeper in its section than the one
  left, as NSH writes that page a new entry.
- **Homepage.** The instance answers `/` with a redirect to the page the user
  opens Hatch to, read on every entry, so nothing else shows first. An app
  asks for it as it starts (`app/screens/start.ts`) and shows nothing for at
  most two seconds; then, or without an answer, it shows the Desk. A link or a
  push that launched the app goes first.
- **Only the section on screen is made**, so a page opened at a chat starts no
  widgets.
- **The theme** follows the user's, and that of an App they gave one, also when
  it is changed in another tab or while the App runs.
- **The model picked last** in this browser is one entry of the local storage
  for both UIs (`hatch.agent.last-selected-model`).
- **Answers** to notifications are recorded as given on the web.
- **Back from a page a link opened in another section** leads through the pages
  above it there (a deployment opened on the Builder page leads to the App's
  deployments, then to the App), and from the last of them to the page the link
  was on.

**Between the two.** NSH leaves for a page of React's with a normal page load.
React's router follows links inside its page, so when the choice is NSH the
server marks React's page (`<html data-web-ui="nsh">`) and the root route
loads the platform UI's screens from the server (`leaveForNsh`). Crossing over
closes the Apps open in the tab.

**Installed apps** open some of these pages in a web view that signs in
through `/api/auth/handoffs/consume`. That answer also chooses React for the
view: they draw the platform UI themselves.

## The desk

In a browser window wider than 560 points, the NSH UI is React's page for
page: the same arrangement, words and functions, in NSH's own look
(`app/screens/desk-mode.ts`). A narrower one, and every native app, has the
tabs or the sidebar of `AppShell`. A page that looks different in the two asks
`DeskModeContext`, or picks with `OnDesk`; what only the desk shows is in
`app/screens/desk/`. Its words are React's, under `web.` and React's own key.
The chat page is the exception: its header, composer, notices and App cards
have a layout of their own (`DESIGN.md`, "Chat in a browser").

- **Menu bar**: the Desk, the Agent and all Apps; the Runner's warning,
  search, notifications and the account (`MenuBar.tsx`). Up to 768 points the
  sections fold into one menu.
- **Dock**: the pinned Apps, the running ones that are not pinned, and all
  Apps. With a mouse it waits below the bottom edge; on touch it has a row of
  its own (`Dock.tsx`). Its names follow React's setting for them.
- **Windows**: every page but the Desk's home is in a window over it
  (`DeskWindow.tsx`, `BesideLayout`). One is in front, the one the address
  names, and one running App can be beside it. Minimizing a window leaves its
  App running and the Dock marks it; closing ends the App. Escape minimizes,
  unless a field or something over the window has the key.
- A maximized window fills the page, and with a mouse the menu bar waits
  above the top edge. The browser keeps that for both UIs (`hatch.desk.windowMaximized`).

The sections stay mounted in `AppShell`, which shows the selected one alone
(`SectionsListedContext`), so a window resized over the limit keeps its pages.

## Finding and copying in a chat

NSH's list keeps only the messages near the screen in the page. The page host
(`clients/web/src/chat`) takes what the whole chat says (`HatchChatText` in
`docs/platform-ui-host.md`), so that "Find in page", select all, a drag over
several messages and Copy reach all of it. Find needs Chrome 102, Firefox 139
or Safari 26.2; an older browser finds what is near the screen. Its limits:

- What only the row shows is copied while the row is in the page, and found
  only there: what an opened step holds, and of a question the card's title,
  the descriptions of its options, "Other" and the answers. Of steps that
  still run, their lines alone are copied.
- The work of a reply is found and copied while it is open. Folded, only its
  line is ("Worked for 32s · 3 steps"), as in the React UI.
- A selection over several messages that starts or ends in a reply still
  being written goes when the reply is saved, as its row gets another key.
  Select all stays.
- Finding backwards scrolls to a message that had no row but does not mark the
  match, and goes on from that message's start.
- Shift and an arrow make such a selection the browser's own again, without
  what is not in the page.
- An App's own chat (`ChatThread` in a native App) has only what is near the
  screen.

## What a page downloads

The entry for browsers, `app/web.tsx`, has the frame of the UI and no screen;
each screen is a file of its own (`app/screens/lazy-screens.tsx`), loaded with
the parts of NSH's engine only it needs. A native package holds them all
(`app/main.tsx`, `all-screens.ts`).

| Opened at                            | First download (Brotli) |
| ------------------------------------ | ----------------------- |
| the Desk, Apps, the chats, Me        | about 1.8 MB            |
| a page under an App's details        | about 2.0 MB            |
| a chat, Notifications                | about 2.6 MB            |
| an App's API or one of its documents | about 2.8 MB            |

The first code block in a chat adds 0.8 MB of syntaxes. A Desk with room for
the chat to start beside its widgets adds 29 KB, which the Agent uses too.

- **Markdown is the difference**: the engine's `TextView` with what it shares
  with math is 0.73 MB, more than all its other parts together. The build
  fails when the entry, or a screen without Markdown, comes to import it
  (`checkPage` in `scripts/build-platform-ui-web.ts`). What `Root.tsx` imports
  is in the first download, so it takes the screens as `Screens`.
- **First what the address names, then the rest.** The page loads the screen
  its address names while it still asks for the session, and the other sections
  a second after that one is there, so they open without a wait.
- **At sign-in.** While the choice is NSH, `/login` downloads what the page
  after it loads first, at low priority: the server lists the files on React's
  page (`<html data-nsh-files>`).
- **After an update** a page from the build before may ask for a file that is
  gone. In place of the screen it then says "Hatch was updated" with Reload;
  when the instance cannot be reached, it offers to try again. The page tells
  the two apart by asking for its files' headers (`isOutdated` in
  `app/core/browser.ts`), for three seconds at most. Code colours and math load inside NSH, which leaves
  them out without a word.

## Leaving the page

While a message is not sent yet, or a dashboard or a setting has unsaved
changes, the browser asks before the page goes: its tab closed, a reload, a
link in the same tab. A screen says so with `ctx.holdsUnsaved` (`app/screens/leaving.ts`). The page
listens for `beforeunload` only then, as some browsers keep no page that does
for the way back. What was typed in a chat, or changed on a dashboard, that is
known to be deleted no longer counts: nobody could send, save or clear it.

Links another program takes (`mailto:`, `tel:`) open as any other link does, in
a tab of their own (`clients/web/src/open-url.ts`): in the page's own, Chromium
would ask for them too, and a web mail would take the page's place. Browsers
close that tab when a program takes the link.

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
- That script asks at once for the engine, the small files every page loads and
  those of the screens the address shows first (`app/core/first-screens.ts`);
  the parts of the engine a screen uses follow the engine. The build reads the
  names from what `nsh package` wrote (`earlyFiles`), and fails when it finds a
  screen's file no more. Later visits ask only for the engine and for
  screens this browser has not had yet: local storage (`hatch.web.loaded`) keeps
  which screens of this build have come. When nothing arrives for ten seconds
  they ask for all, as the browser may have dropped some.
- Until the UI runs the page shows the logo, and after four seconds that it is
  still loading (`clients/web/src/loading-page.ts`). "Try again" and "Open the
  classic version" (`?web-ui=react`, the same address in React) come only when
  something is wrong, with what it is: a file failed; nothing has arrived for
  ten seconds while files are on their way (a slow line that delivers does not
  count, and they go when bytes come again); or everything has arrived and the
  UI does not start. The UI's own "Could not start" screen has the link too. A
  browser too old for the script gets the link after ten seconds.
- A build that fails leaves the package of the one before it in place: the
  native and the web package are made beside it and take its place together.

In development, `pnpm dev` shows React until `pnpm build:platform-ui` has made
`dist/platform-ui/web`, and NSH from then on: that build, whatever the sources
say, so run it again after a change to the platform UI. To work on the React
UI beside such a build, put `HATCH_WEB_UI=react` in `.env.local` or open
`/?web-ui=react`.

`pnpm build` renders React's shell with React as the default, whatever
`HATCH_WEB_UI` says: an NSH build that is there already must not answer.
