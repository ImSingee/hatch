# An App on the home screen

**The phone must be able to reach the instance each time the icon is opened.**
The page behind the icon comes from the instance, so while the instance cannot
be reached the icon does nothing useful, even with Hatch installed. The page
registers no service worker to hide that.

Any App with a UI can have an icon on a phone's home screen that opens it in
Hatch. Turn it on under Home screen on the App's manage page or with
`hatch app shortcut enable <app>`, then open the address on the phone:

- **iPhone and iPad:** in Safari, Share, Add to Home Screen (under View More
  on iOS 27). Keep "Open as Web App" on where there is such a switch (iOS 26
  and later); without it the icon opens Safari, where the page only shows its
  steps and buttons. Tried in the iOS 27.2 Simulator only. Older systems have
  no switch and go by a tag the page has for them.
- **Android:** in Chrome, the menu, Add to Home screen. The icon carries a
  small Chrome badge.

Opened in a browser on a Mac or Windows PC, the page shows its steps and
buttons and does not go to the App by itself. How an icon made there or with
another browser behaves has not been tried.

## What the page does

`GET /s/<token>` answers without a session (`src/server/shortcut-page.ts`). It
is not part of the Web UI, whose web manifest would name the icon after Hatch.

Opened from its icon, the page goes to
`hatch://app/<slug>?instance=<origin>`. If it is still there after four
seconds, it shows "Open in Hatch" and "Open as a web page", and on Android how
to add it below them. Opened in a browser tab, it shows how to add it first.
Neither Apple nor Google promises that the jump happens without a question, so
a later system may ask first; the button is then the way.

Without Hatch on the phone the same buttons show. On an iPhone a second press
may first bring up Safari's note that the address is invalid.

- On Apple systems the page knows it was opened from its icon by
  `navigator.standalone`. iOS keeps the page in memory, so it goes to the App
  again each time it is shown. It asks the instance first, for at most two
  seconds, and loads again when the App has a new slug or the page is off. iOS
  leaves an extra card in the app switcher.
- Only Apple systems get the tag `apple-mobile-web-app-capable`. Before iOS 26
  it is what makes the icon open the page like an app; Chrome on Android may
  read it too and ask before each jump.
- On Android the icon has an address of its own, the page's with `?home`. It
  comes from a manifest at `GET /s/<token>/manifest.json`, whose `display` is
  `browser`: with any other value Chrome installs the page as a web app and asks
  before each jump. The page takes the mark out of its tab at once, because
  Chrome shows a tab that has the icon's address again instead of opening the
  icon, also after Android ended Chrome, and that tab does not go to the App.
  Only Android gets the manifest, because Safari reads one too. An Android
  browser that does not read it makes an icon that shows the steps and buttons.

The link and every address on the page come from the instance's configured
public origin (`APP_URL`), never from the request's `Host` header. The manifest
holds paths only, so the icon opens the address it was added from.

## Address, name and picture

The address is not a secret. The page shows the App's name, slug and picture
and the instance's address, and gives access to nothing: Hatch and the web
page still need a sign-in. It is off for every App until someone turns it on.

- Renaming the App's slug does no harm: the page finds the App by its token.
- A new address, or turning the page off, makes icons already on a home screen
  stop working for good. Turning it on again gives a new address. An old or
  unknown address answers one 404 page that names nothing.
- The phone copies the name and the picture when the icon is added. A later
  change is not expected to reach icons already there (not tried).
- The picture is the page's own if it has one, else the App's icon, else the
  first letter of the App's name, drawn by the server with the fonts in the
  image. For a writing system they lack, the tile stays plain. An instance
  that runs outside the image needs a sans-serif font and fontconfig.
