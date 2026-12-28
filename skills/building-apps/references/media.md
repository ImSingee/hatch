# Sound and video in a native App

Read this reference when the user wants a native App to play music, podcasts,
recordings or video, or to make sounds.

Declare `media` in `app.native`; the user grants it on the App's manage page
(see [Native capabilities](native-capabilities.md)). So far Hatch's native iOS
and Android apps and Hatch for Mac play: tell the user, and build the App so
that it works without. It never works on the web.

Playing on with the phone locked, and the lock screen's controls, are built but
not yet seen on a phone, only in a simulator: do not promise them, and ask the
user to try.

| The user wants                                                              | Use                                                          |
| --------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Sound or video that goes on off screen, a queue, the lock screen's controls | `media`, with files of the App's backend or public addresses |
| A short sound for feedback, at most 5 seconds                               | `Sound`, with a file of the App's source                     |
| Longer audio that ships with the App                                        | `ClipPlayer`                                                 |
| Video that ships with the App                                               | `ClipVideo`                                                  |

## Playing a queue

```tsx
import { Button } from '@hatch/ui';
import { media, useMedia } from '@hatch/app/native/media';

// Show it only where `await media.supported()` is true.
export function Player() {
  const player = useMedia();
  const play = () =>
    media.play({
      items: [
        {
          id: 'ep-41',
          path: '/episodes/41.m4a',
          title: 'Episode 41',
          artist: 'Garden notes',
          artwork: '/covers/41.jpg',
        },
        { id: 'ep-42', path: '/episodes/42.m4a', title: 'Episode 42' },
      ],
      start: { id: 'ep-41', seconds: 312 },
    });
  const playing = () => player()?.status === 'playing';
  // One button that reads the signal: it changes each second.
  return (
    <Button
      label={playing() ? 'Pause' : 'Play'}
      onPress={() =>
        void (playing() ? media.pause() : player() ? media.resume() : play())
      }
    />
  );
}
```

- `path` is a path of the App's own webhook: `/episodes/41.m4a` is
  `/__webhook/episodes/41.m4a` in the backend. It needs
  `webhook.auth: 'platform'`; the device signs in by itself. Answer `Range`
  requests, or seeking does not work: see
  [Serving media from a webhook](backend-integrations.md#serving-media-from-a-webhook).
  Do not redirect.
- Put every name that comes from data through `encodeURIComponent`. A path
  with `..`, `//` or an encoded slash is refused, so name files by id rather
  than by folders the user typed.
- `url` plays a public `https:` address instead. Its server sees the
  device's address, and gets no credential.
- There is no HLS (`.m3u8`); serve whole files.
- A queue has 1 to 100 items, an `id` once, `id` and `title` 1 to 200
  characters, `rate` 0.5 to 2. One item that breaks a rule, or whose address is
  refused, refuses the whole queue: `play` throws and nothing plays, so cut
  long titles and leave out what has no file. An App may start 30 queues a
  minute.
- Artwork over 2 MB or 50 megapixels is left out; the rest plays on.
- `useMedia()` follows what this App plays, also when the user pauses on the
  lock screen: draw from it, and keep no state of your own. It is null when
  the App plays nothing. When `status` is `failed`, show why (`error`) and
  offer `media.resume()`, which tries again.
- `<MediaView class="w-full aspect-video" />` shows the picture when an item
  has `kind: 'video'`.
- Start to play when the user taps something. Only the App on screen may
  start; a glance button and a background task may not, and a Desk widget may
  only pause and resume.

The sound also goes on when the phone ends the App in the background. It stops
when the user closes the App with Close in Hatch; to leave its page is no
close. Give the player a Stop of its own (`media.stop()`) where that matters.

The device has one player for all Apps. When another App plays, this one
gets the error `replaced` and then null.

## Going on where the user stopped

The sound goes on after the App has closed, so the App cannot save the
position as it plays. Read it when the App opens:

```tsx
const { playback, last } = await media.status();
if (!playback && last) await savePosition(last.itemId, last.seconds, last.at);
```

`last` stays on the device until the App plays again, and goes when the user
signs out. Keep the position in the App's own data for other devices.

## Sounds that ship with the App

```tsx
import { media, Sound } from '@hatch/app/native/media';
import ding from './assets/ding.mp3';

const done = (await media.supportsClips()) ? await Sound.load(ding) : null;
done?.play();
```

`Sound`, `ClipPlayer` and `ClipVideo` are NSH's `Sound`, `AudioPlayer` and
`Video`, and work in the iOS and Android apps and Hatch for Mac too; `nsh check` writes their types to `app/.nsh/types/nsh/index.d.ts`.
They play files of the App's source only, never an address, and end with the
App.
On Android a `ClipPlayer`, or a `ClipVideo` that is not muted, pauses what
`media` plays, and it stays paused: call `media.resume()` after the clip if it
should go on. A `Sound` plays over it and is at most 5 seconds long.
