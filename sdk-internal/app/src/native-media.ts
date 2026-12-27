// @ts-self-types="./native-media.d.ts"
/**
 * @hatch/app/native/media — sound and video, for an App that holds the
 * native capability `media`. Two kinds:
 *
 * - `media` plays the App's own files or public addresses in the device's
 *   player: it goes on with the App off screen, and shows on the lock screen.
 * - `Sound`, `ClipPlayer` and `ClipVideo` play files that ship with the App,
 *   while the App is on screen.
 */
import { host, nativeComponent, signal } from 'nsh';
import { APP_ACTION, BACKGROUND_TASK, GLANCE_ACTION } from './native-bridge.js';
import { native, nativeSupport } from './native.js';

/**
 * For files that ship with the App: a short `Sound` for feedback, a
 * `ClipPlayer` for longer audio, `ClipVideo` for video. The first two need
 * `media.supportsClips()`.
 */
export { AudioPlayer as ClipPlayer, Sound, Video as ClipVideo } from 'nsh';

const MEDIA = 'media';

export type MediaItem = {
  /** The App's own name for it, unique in the queue: up to 200 characters. */
  id: string;
  /** What the system's controls show: up to 200 characters. */
  title: string;
  artist?: string;
  album?: string;
  /**
   * A picture, at most 2 MB: a path of the App's webhook (`/covers/41.jpg`)
   * or an `https:` address.
   */
  artwork?: string;
  /** `audio` when left out. */
  kind?: 'audio' | 'video';
  /** How long it is, shown until the device knows. */
  seconds?: number;
} & (
  | {
      /**
       * A path of this App's own webhook, `/episodes/41.m4a` for
       * `/__webhook/episodes/41.m4a`, which needs `webhook.auth: 'platform'`.
       * Encode a name that may hold `%`, `?` or `#` with
       * `encodeURIComponent`.
       */
      path: string;
      url?: undefined;
    }
  | {
      /** A public `https:` address. Its server sees the device's address. */
      url: string;
      path?: undefined;
    }
);

export type MediaQueue = {
  /** 1 to 100, played one after the other. */
  items: MediaItem[];
  /** Where to begin: the first item's start when left out. */
  start?: { id?: string; seconds?: number };
  /** 0.5 to 2; 1 when left out. */
  rate?: number;
};

export type MediaState = {
  status: 'loading' | 'playing' | 'paused' | 'ended' | 'failed';
  itemId: string;
  /** The item's place in the queue, from 0. */
  index: number;
  seconds: number;
  /** Null until it is known. */
  duration: number | null;
  rate: number;
  /**
   * Why it `failed`: `network` (no answer), `unavailable` (the server failed),
   * `unauthorized`, `not_allowed`, `not_found`, `unsupported_source` (the
   * device cannot play it) or `failed`; `resume` tries again. Or, `paused`,
   * that another App plays now: `replaced`. More may come.
   */
  error: string | null;
};

export type MediaStatus = {
  /** What this App plays; null when it plays nothing. */
  playback: MediaState | null;
  /**
   * Where the App's last queue stopped, also while the App was closed. Kept
   * until it plays again. `at` is in Unix milliseconds.
   */
  last: { itemId: string; seconds: number; at: number } | null;
};

/**
 * Percent-encodes what an address may not hold as it is: spaces, letters
 * beyond ASCII and some signs. The device takes the strict form only and
 * checks it. `%`, `?`, `#`, `/` and `\` keep their meaning, right or wrong.
 */
function encoded(address: string): string {
  const [, origin = '', rest] = /^(https?:\/\/[^/?#]*)?([^]*)$/i.exec(address)!;
  return (
    origin +
    rest
      .replace(/[^\x21-\x7e]+|["<>[\]^`{|}]/gu, encodeURIComponent)
      .replaceAll("'", '%27')
  );
}

const command = async (method: string, args: unknown = {}) =>
  (await native.call<{ state: MediaState | null }>(MEDIA, method, args)).state;

/**
 * The device's player. It is one for all Apps: what another App plays takes
 * this App's place. A command answers what the App plays after it, null when
 * it plays nothing.
 *
 * A call fails with a `HostCallError` whose `code` is
 * `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` (see `supported()`),
 * `invalid_argument`, or of `play` `not_in_front` (only the App on screen
 * starts to play), `unsupported_source` (HLS) or `too_many` (30 times a
 * minute).
 */
export const media = {
  /** Whether `play` works here. Never on the web. */
  supported: (): Promise<boolean> => native.supports(MEDIA),

  /**
   * Whether `Sound` and `ClipPlayer` may play here. Never on the web, nor in
   * a background task, a glance action or an App action: they have no window.
   */
  async supportsClips(): Promise<boolean> {
    const { surface } = host.params;
    if (
      surface === BACKGROUND_TASK ||
      surface === GLANCE_ACTION ||
      surface === APP_ACTION
    )
      return false;
    return (await nativeSupport()).granted.includes(MEDIA);
  },

  /**
   * Plays a queue in place of what plays now. It resolves once the device has
   * the queue, before the sound: an item that cannot be played shows in the
   * state.
   */
  async play(queue: MediaQueue): Promise<MediaState> {
    const items = queue.items.map((item) => ({
      ...item,
      ...(typeof item.path === 'string' && { path: encoded(item.path) }),
      ...(typeof item.url === 'string' && { url: encoded(item.url) }),
      ...(typeof item.artwork === 'string' && {
        artwork: encoded(item.artwork),
      }),
    }));
    return (await command('play', { ...queue, items }))!;
  },

  pause: () => command('pause'),
  /** Goes on; after a failure tries again, after the end begins anew. */
  resume: () => command('resume'),
  /** Ends the playback. `status().last` remembers where. */
  stop: () => command('stop'),
  /** The next item. Nothing happens at the last. */
  next: () => command('next'),
  /** The item's start, or within its first 3 seconds the item before. */
  previous: () => command('previous'),
  seek: (seconds: number) => command('seek', { seconds }),
  setRate: (rate: number) => command('setRate', { rate }),

  async status(): Promise<MediaStatus> {
    if (!(await native.supports(MEDIA))) return { playback: null, last: null };
    const { playback, last } = await native.call<MediaStatus>(MEDIA, 'status');
    return { playback, last };
  },
};

const playback = signal<MediaState | null>(null);
let heard = false;
let asked = false;
// Here and not in `useMedia`: NSH ends a listener with the component that
// made it, and the state is every component's.
host.on('hatch.native.media.changed', (payload) => {
  heard = true;
  playback.set((payload as { state: MediaState | null }).state);
});

/**
 * What the App plays, for its interface: null when it plays nothing. It
 * follows every change, also one the user makes on the lock screen, and the
 * position once a second.
 */
export function useMedia(): () => MediaState | null {
  if (!asked) {
    asked = true;
    // What was playing before this App started, unless a change was faster.
    void media.status().then(
      (status) => {
        if (!heard) playback.set(status.playback);
      },
      () => undefined,
    );
  }
  return playback;
}

/**
 * The picture of the video the App plays with `media`, sized by its style.
 * Empty while it plays none.
 */
export const MediaView: ReturnType<typeof nativeComponent> = nativeComponent(
  'HatchMediaView',
  { props: [] },
);
