# Mobile UI conventions

The native app follows Desk, the visual system specified in the repository's
`DESIGN.md`, with each phone platform's habits on top. The brand is the same
on every platform: colours and the accent, App icons and monograms, the
radius scale, content and copy. Type, navigation, controls, sheets, touch
targets and materials follow the platform: iOS's Human Interface Guidelines
(large titles, inset grouped lists, the system tab bar, 44-point targets) or
Material 3 on Android (top app bars, flat lists, filter chips, pill buttons,
the navigation bar, a floating action button, 48-dp targets). These habits
live in `src/ui/habits.ts` (pure rules: type scale, weights, control sizes,
faces) and `src/ui/look.ts` (`look`, `byLook`, `weights`, `controls` for this
platform); shared components in `src/ui` branch on them, screens and
routes do not. A control drawn smaller than the touch target (a segment, a
chip) sits inside a pressable of the full target height: a hit slop cannot
reach past its parent.

Every colour, radius, font and shadow comes from the instance theme: the
platform resolves it, the app caches it per instance and draws the built-in
desk theme until then. Components read it with `useTheme()`, `usePalette()`,
`useAccent()` or styles built with `themedStyles` (`src/ui/theme-context.tsx`)
while rendering, never at module scope, so the provider in `app/_layout.tsx`
restyles the whole app. Values that do not change with the theme (sizes,
tiles, motion) still come from `packages/hatch-design-tokens/tokens.json`
through `src/ui/theme.ts`; weights and type sizes come from `look.ts`. Write
no hex, `rgb()`, radius, font-family or font-weight literal anywhere else
(pills use `pill`, circles `'50%'`; the ground shapes' sizes, positions and
corner radii in `src/ui/ground.tsx` are drawing geometry, as `DESIGN.md`
says). Text draws with the platform font (SF Pro, Roboto) when the theme
keeps the default sans face (Nunito) or `system`, as Apps built with
`@hatch/ui` do on a phone; a face the theme names stays. Code and
identifiers are JetBrains Mono, linked into the binary by `expo-font` in
`app.config.ts`. System controls (tab bar, navigation bar, native fields and
menus) keep the system font. On iOS a sheet on the ground floats on
`shadows.card` and a group is an inset grouped list divided by hairlines; on
Android cards are filled without elevation and lists sit on the ground
without dividers. Never nest a shadowed sheet in another. App tiles go
through `AppTile`, which shows the App's stored icon and falls back to the
monogram. A tile's touch-and-hold actions go through `TileMenu` (the system
context menu on iOS, an anchored Material menu on Android), never an alert.
Keep every text/surface pair at 4.5:1 or better; `theme.test.ts` guards the
pairings. Respect Reduce Motion for the egg loader.

Web surfaces are opaque white by default. Only pages that leave their
background to the app, the `/mobile/` pages, pass `transparent` to
`SecureSurface`, so the desk ground shows through; App surfaces stay opaque.

The tab bar is the system one: Home, Apps, Agent and Me by default. Which
sections sit in it, their order and the start page stay the user's choice
(Tabs & start page); never hard-code the tabs. `normalizeNavigation` drops a
saved section that no longer exists, and a start page that named one becomes
the first visible tab (or Me). The home tab keeps the `dashboard` id.

React Native owns page composition, buttons, rows, tiles, the transcript,
composer, questions and attachment previews. Use `@expo/ui` where the system
control carries real behavior: text fields, menus/pickers and their native
selection, and SF Symbols. Keep each SwiftUI/Compose subtree inside its Host,
and do not put React Native content inside native controls without the
supported bridge.

Keep Expo Router's native stack, system browser authorization, native alerts,
and Photos/Files pickers. Preserve native disabled, selected, and destructive
states. Keep every touch target at least `controls.target` (44 points on iOS,
48 dp on Android), let text wrap/scale, and avoid competing safe-area or
keyboard insets. Use platform files for platform-specific
APIs; keep the other platform buildable without claiming unperformed acceptance.

A scrolling page's main scroll view is its first view (`ScrollScreen`, or
`PageRoot` plus `pageScrollProps`), with the masthead inside the content. Native
tabs only find a first-descendant scroll view, and UIKit then owns the tab bar,
status bar and home indicator insets; never pad for the tab bar by hand. Drive a
`RefreshControl` only from a user pull through `usePullToRefresh`, keep it
mounted, and never bind `refreshing` to query fetch state.

The app resizes while it runs: iPhone Duo moves it between a compact outer
display and a regular-width inner display that can fold, beside another app
or under a vertical bar. Size layouts from their container (`useFoldSplit`,
`Reflow`, `Columns`, `TileGrid` in `src/ui/columns.tsx`), never from the
screen, the device, orientation or a width read once. Where the display folds
is what UIKit reports as division reserved regions, read by the local
`modules/hatch-fold` view behind each container (iOS 27.1 SDK and later;
older SDKs and systems report no fold). Two columns keep their gutter on a
fold that crosses them. Without a fold, peer columns split evenly and start at
the leading edge, while a list beside its detail (`ListDetail`) gives the list
about a third of the width. Tile grids ignore the fold: like the system home screen,
their tiles run across the whole width. Toolbars, tab bars and navigation bars move to a vertical
bar on the side; that bar, like any safe area, may sit on one edge only, so
read each edge's inset from the view that lays out (a nested
`SafeAreaProvider` or `SafeAreaView`), never the window's. Put header actions
in `Stack.Toolbar` items with both an SF Symbol and a title; custom
`headerLeft`/`headerRight` views cannot join the vertical bar. On Android a
`Stack.Toolbar` turns a hidden toolbar back on (`headerShown: true`), so a
screen that hides it, such as the App screen, renders its toolbar on iOS only. The Agent list
shows the open conversation beside itself when both fit and pushes it on a
compact width; folding or unfolding keeps that conversation open. Production
builds need the iOS 27.1 SDK or later for the full-display Duo layout.

Web surfaces decide every navigation in `src/core/surface-navigation.ts` and
leave the app only through `useExternalLink`. New windows arrive through
`onOpenWindow`; on Fabric `onShouldStartLoadWithRequest` cannot tell them apart.
Every new window opens outside the app: web pages in the system browser, any
other scheme (`mailto:`, `tel:`, `someapp://…`) in the app that owns it. Open
such links with `Linking.openURL` directly; never gate them on `canOpenURL`,
which needs every scheme declared in `LSApplicationQueriesSchemes` (iOS) or
`<queries>` (Android). Keep the sign-in handshake, credential and frame
boundaries covered by its tests.

Deep links name pages by their Hatch web paths (`hatch://app/<slug>#<route>`,
`hatch://app/<slug>/manage` for the App page, `hatch://agent/<id>`, optional
`?instance=<origin>`); phone-only pages (such as `/more/pin-app`) live
under `/more`. `src/core/deep-link.ts` owns the grammar and the path table:
a new screen gets a path there and in its tests, never a route of its own in
Expo Router's linking. `app/+native-intent.ts` hands system links to the
inbox and returns null, so Expo Router never routes them;
`useDeepLinkLifecycle` opens them once the saved sign-in is restored, and
notification taps and links followed in web surfaces go through the same
inbox. A link only navigates: it never changes data, starts a run, fills a
draft, signs in or adds an instance. It may switch to another instance this
phone is signed in to, after asking unless it is a decrypted push. Pages
without a screen open in the browser; a web surface leaves those in place.
Notification URLs (the detail's link and a verified auto-open on tap) go
through `notificationUrlAction`: Hatch pages by address or deep link open in
the app, and a `hatch:` link never leaves for the system. Any other scheme is
allowed to leave: web pages open in the browser and other schemes (`mailto:`,
`someapp://…`) in the app that owns them; document schemes (`javascript:`,
`data:`, …) open nothing.

An App names itself: the shell never shows an App's title, on its screen or
beside another. `src/ui/app-chrome.tsx` owns that chrome. On iOS the App screen
keeps the native navigation bar, transparent and untitled, so back and reload
float over the App as bar buttons; UIKit adds the bar to the safe area of the
WebView and the native App view, so the App's own title sits below them, and
on an iPhone Duo the items move to the vertical bar. Android's toolbar adds
nothing to their insets, so there the screen hides it and draws a row above
the App with tonal back and reload buttons; as with the native bar, back shows
only when the screen has one to return to (`useCanGoBack()`). An App beside
the screen in front gets a row of reload, hide and close. Floating controls
never cover the App: anything the App cannot inset itself for gets a row of
its own above it. A view the shell draws in the App's place (an error, a
failed engine) is not inset by UIKit, so it goes in `ClearOfAppBar`, which
clears the transparent bar only inside the App screen's `AppScreenContent`;
the same surfaces on other screens (a dashboard in Library) sit below an
opaque bar and get no extra space.

An App screen's back steps through WebKit's own `canGoBack` before leaving.
While the page has history the screen turns off its native swipe
(`gestureEnabled`), WKWebView's swipe takes over, and `useWebHistoryBack` turns
the back button and Android back into one page step; other removals pass. The
sign-in pages are replaced, never pushed, so they never become history.

Authentication, query identity, cancellation, draft ownership, and duplicate
submission guards are independent of presentation. Native text bindings must
not echo delayed JavaScript edits over newer text or reset selection. Submission
must read current native field snapshots. Preserve the compact composer's
scrolling height bound and the separate accessible attachment/send action row.

Install dependencies with `pnpm exec expo install` from mobile. Adding or changing
native modules requires prebuild, native compilation, and installation; Metro
reload is insufficient. Verify real iOS Simulator interactions with screenshots
and recordings, including keyboard, small screens, safe areas, light and dark themes,
Dynamic Type, and affected login/chat/attachment flows. State the exact runtime;
web previews and Metro exports are not native runtime acceptance. Do not describe
a Simulator as a physical device.
