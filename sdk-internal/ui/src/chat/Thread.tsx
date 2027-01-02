import {
  List as BaseList,
  Text,
  View,
  batch,
  cleanup,
  effect,
  signal,
  untracked,
} from 'nsh';
import type { JSX, ListRef } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { Each, If } from '../core/control';
import {
  byLook,
  currentPane,
  deskPhone,
  mobileLook,
  pageInsets,
} from '../core/env';
import { BottomChromeContext } from '../navigation/nav-context';
import { PhonePageContext } from '../core/list-top';
import { CHAT_FOLLOW_THRESHOLD } from '../core/metrics';
import { heldLoad } from '../display/List';
import { Spinner } from '../display/Spinner';
import { Glyph } from '../icons/Icon';
import type { GlyphColor } from '../icons/Icon';
import { IconChevronDown, IconChevronUp } from '../icons/icons.gen';
import { Button } from '../input/Button';
import { KeepPlaceContext } from './keep-place';
import { ChatMarkdown } from './Markdown';
import { ThreadPlaceContext } from './thread-place';
import type { ThreadPlace } from './thread-place';
import { mentionText, splitMentions } from './mentions';
import type { ComposerMention } from './mentions';

export type ChatThreadProps<T> = {
  /** What screen readers call the conversation: "Conversation". */
  label: string;
  /** The messages, oldest first. */
  items: readonly T[];
  /** The id of each message: a message keeps its row, and what it holds,
   * as messages arrive and older ones load. */
  getKey: (item: T) => string;
  /** One `ChatMessage` (or anything else, such as an `AskCard`) per
   * message; `item()` follows the message as it changes. A row that
   * scrolls far away is made again when it returns: keep what the user
   * entered in it, such as an `AskCard`'s `draft`, in the App's data. */
  renderItem: (item: () => T) => JSX.Element;
  /** The reader scrolled near the oldest message: load older ones and put
   * them before `items`. The messages on screen stay where they are. */
  onLoadOlder?: () => void;
  /** Older messages are loading: a spinner above the first message, and
   * `onLoadOlder` waits for it to end. */
  loadingOlder?: boolean;
  /** Shown in place of the messages while there are none: an
   * `EmptyState`, suggestions. */
  empty?: JSX.Element;
  /** The keys of the messages on screen, oldest first, each time they
   * change: whether the reader reached the newest, which they read. */
  onViewable?: (keys: readonly string[]) => void;
  /** Scrolls to a message, its top at the top of the thread: each new
   * request (a new object) scrolls once, when that message is listed.
   * `animated: false` goes there at once. */
  scrollTo?: { key: string; animated?: boolean } | null;
  /** Where messages shorter than the thread rest: at its `end`, next to the
   * composer (default), or at its `start`. */
  rest?: 'start' | 'end';
  /** The widest the messages get, in points. */
  maxWidth?: number;
};

/**
 * The messages of a conversation, filling the space it is given and
 * scrolling on its own: put it in a `Page` with `scroll={false}`, above a
 * `Composer`. It opens at the newest message and rests at the bottom while
 * the messages are short. A reader at the bottom stays there as messages
 * arrive and a reply streams in; one scrolled up keeps their place.
 */
export function ChatThread<T>(props: ChatThreadProps<T>): JSX.Element {
  return (
    <If
      when={props.items.length === 0 && props.empty !== undefined}
      else={<Messages {...props} />}
    >
      <View class="flex-1 self-stretch items-center justify-center p-4">
        {props.empty}
      </View>
    </If>
  );
}

/** The space above and under the messages and between them, in points:
 * `gap-4 py-4`. */
const THREAD_SPACE = 16;

/** The list's scrolling, once it is mounted. */
function listHandle() {
  let list: ListRef | null = null;
  let height = 0;
  let extent = 0;
  /**
   * Room above the messages, in points, part of what scrolls. Messages
   * shorter than the thread rest at its bottom, where a row that grows
   * pushes the rows above it up and no scroll can bring them back. So the
   * blank space above them becomes room as a row changes, and the row grows
   * down. `null` until a row changes.
   */
  const room = signal<number | null>(null);
  const place = () =>
    (list?.measureScrollPosition() ?? Promise.resolve(null)).catch(() => null);
  /** Makes a change with the messages staying where they are: the scroll
   * goes out with the change, so no frame shows the end. `folded`: the
   * index of a message the change folds. One that began above the thread
   * shows its beginning then: the reader's place in it is gone. */
  const keepPlace = (change: () => void, folded?: () => number) => {
    void place().then((at) => {
      batch(() => {
        // Blank space on screen is above the first message.
        // The list's own space there is its padding and the gap after its
        // header, which takes one when it is empty too.
        const above =
          at?.index === 0 ? Math.max(0, -at.offset - 2 * THREAD_SPACE) : 0;
        if (at && (above > 0 || untracked(room))) room.set(above);
        change();
      });
      if (at)
        list?.scrollToIndex({
          index: at.index,
          viewOffset:
            at.offset > 0 && at.index === folded?.()
              ? THREAD_SPACE
              : -at.offset,
          animated: false,
        });
    });
  };
  return {
    /** Left out until there is room: given one from the start, Android's
     * list lays out every message above the end it opens at. One given
     * later replaces all that `contentClass` says, so it says that too. */
    contentStyle() {
      const above = room();
      return above === null
        ? undefined
        : {
            paddingTop: THREAD_SPACE + above,
            paddingBottom: THREAD_SPACE,
            gap: THREAD_SPACE,
          };
    },
    keepPlace,
    bind(ref: ListRef) {
      list = ref;
    },
    resized(next: number) {
      height = next;
    },
    /** The content's height changed. One that fits the thread rests at its
     * bottom without the room. */
    measured(content: number) {
      extent = content;
      if (untracked(room) && content <= height) room.set(0);
    },
    /** A scroll came to rest at `offset`: the room out of view is let go
     * (`keepPlace` keeps only what shows). */
    rested(offset: number) {
      if (offset > 0 && untracked(room)) keepPlace(() => undefined);
    },
    /** The item at the top and how far into it, `null` at the end, where the
     * thread follows what arrives. */
    async placeAt(offset: number) {
      return offset >= extent - height - CHAT_FOLLOW_THRESHOLD ? null : place();
    },
    goTo({ index, offset }: { index: number; offset: number }) {
      list?.scrollToIndex({ index, viewOffset: -offset, animated: false });
    },
    scrollTo(index: number, animated: boolean) {
      list?.scrollToIndex({ index, animated });
    },
  };
}

/** Keeps in `kept` where the reader is, and leads a list made again around the
 * same messages, whose keys `keys` says, back there. */
function readerPlace(
  kept: { place: ThreadPlace | null } | null,
  list: ReturnType<typeof listHandle>,
  keys: () => readonly string[],
) {
  let back = kept?.place ?? null;
  let replaced = false;
  cleanup(() => (replaced = true));
  const index = () => (back ? untracked(keys).indexOf(back.key) : -1);
  const start = index();
  return {
    opening:
      start < 0 ? { initialScrollAtEnd: true } : { initialScrollIndex: start },
    /** Once the content has its height, `extent`. */
    restore(extent: number) {
      if (!back || extent <= 0) return;
      const at = index();
      if (at >= 0) list.goTo({ index: at, offset: back.offset });
      back = null;
    },
    /** A scroll came to rest at `offset`. */
    keep(offset: number) {
      if (!kept) return;
      void list.placeAt(offset).then((at) => {
        // The list that took its place says it from then on.
        if (replaced) return;
        const key = at ? untracked(keys)[at.index] : undefined;
        kept.place =
          at && key !== undefined ? { key, offset: at.offset } : null;
      });
    },
  };
}

/** The room of the tab bar the messages run on under (`PhonePage`). */
function UnderBar(): JSX.Element {
  const bottom = BottomChromeContext();
  const insets = pageInsets(currentPane());
  return (
    <View class={insets.bottomClass()} style={insets.bottomStyle()}>
      <View class={bottom()} />
    </View>
  );
}

function Messages<T>(props: ChatThreadProps<T>): JSX.Element {
  const older = heldLoad(
    () => props.loadingOlder === true,
    () => props.onLoadOlder?.(),
  );
  const list = listHandle();
  const under = PhonePageContext().underBar === true;
  // Built again around the messages it had, it opens where the reader was.
  const reader = readerPlace(ThreadPlaceContext(), list, () =>
    props.items.map((item) => props.getKey(item)),
  );
  // The request handled last: one waits until its message is listed.
  let handled: { key: string } | null = null;
  effect(() => {
    const request = props.scrollTo ?? null;
    const index = request
      ? props.items.findIndex((item) => props.getKey(item) === request.key)
      : -1;
    if (!request || request === handled || index < 0) return;
    handled = request;
    untracked(() => list.scrollTo(index, request.animated ?? true));
  });
  const messages = (
    <BaseList
      ref={(node) => list.bind(node)}
      onViewableItemsChange={({ viewableItems }) =>
        props.onViewable?.(
          [...viewableItems]
            .sort((a, b) => a.index - b.index)
            .map((token) => token.key),
        )
      }
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no list element; the role is its list.
      role="list"
      accessibilityLabel={mobileLook ? undefined : props.label}
      class="flex-1 self-stretch"
      contentClass="gap-4 py-4"
      onLayout={(event) => list.resized(event.bounds.size.height)}
      onContentSizeChange={(event) => {
        list.measured(event.size.height);
        reader.restore(event.size.height);
      }}
      onScrollEnd={(event) => {
        list.rested(event.offset.y);
        reader.keep(event.offset.y);
      }}
      contentStyle={list.contentStyle()}
      each={props.items}
      keyExtractor={(item) => props.getKey(item)}
      alignment={untracked(() => props.rest) === 'start' ? 'top' : 'bottom'}
      {...reader.opening}
      maintainVisibleContentPosition={{
        autoscrollToBottomThreshold: CHAT_FOLLOW_THRESHOLD,
      }}
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      onLoadMoreAtStart={older}
      // Left out, not `undefined`: a footer takes a gap whatever it is.
      {...(under ? { footer: () => <UnderBar /> } : {})}
      header={() => (
        <If when={props.loadingOlder === true}>
          <View class="items-center py-2">
            <Spinner size="md" color="muted-foreground" />
          </View>
        </If>
      )}
    >
      {(item) => (
        // A cell is reused for other messages: each message gets a row of
        // its own, so a recycled cell never shows another's state.
        <View
          class="w-full max-w-3xl self-center px-4"
          style={{ maxWidth: props.maxWidth }}
        >
          <Each of={[item()]} key={props.getKey}>
            {(value) => (
              <KeepPlaceContext.Provider
                value={(change, folds) =>
                  list.keepPlace(
                    change,
                    folds
                      ? () =>
                          props.items.findIndex(
                            (other) =>
                              props.getKey(other) === props.getKey(value()),
                          )
                      : undefined,
                  )
                }
              >
                {props.renderItem(value)}
              </KeepPlaceContext.Provider>
            )}
          </Each>
        </View>
      )}
    </BaseList>
  );
  // The name is not the list's on iOS and Android, as a page's is not its
  // scroll view's (`PlatformBody` in layout/Page.tsx).
  return mobileLook ? (
    <View
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no fieldset; the role is its group.
      role="group"
      accessibilityLabel={props.label}
      class="flex-1 self-stretch"
    >
      {messages}
    </View>
  ) : (
    messages
  );
}

export type ChatMessageProps = {
  /** Who wrote it: the user's own message, or the Agent's reply. */
  role: 'user' | 'agent';
  /** The message: the user's as plain text, the Agent's as Markdown. */
  text: string;
  /** The mentions in the user's text, as `Composer` sent them: they stand
   * out from the words around them. */
  mentions?: readonly ComposerMention[];
  /** Folds a long message of the user's: more than about eight lines show
   * in part, with a button under them to see all. Keep `open` in the App's
   * data, as a row that scrolls far away is made again. */
  fold?: {
    open: boolean;
    onToggle: () => void;
    /** What the button says: "Show all", "Show less". */
    labels: { open: string; close: string };
    /** The button is a chevron at the end of the bubble. */
    inside?: boolean;
  };
  /** The reply is still arriving: Markdown its end leaves open shows as
   * if closed, and a caret marks where the text grows. */
  streaming?: boolean;
  /** Content under the text: attachments, an `AskCard`, a card. */
  children?: JSX.Element;
  /** A short line under the message: its time, "Sending…", "Stopped". */
  meta?: string;
  /** A link in the Agent's reply was pressed. Without it another App's link
   * opens here, and a web, mail or phone link outside the App. */
  onLinkPress?: (url: string) => void;
};

/** What shows of a folded message, in points: `max-h-45`, about eight
 * lines. */
const FOLDED_HEIGHT = 180;

const ON_ACCENT = {
  glyph: 'primary-foreground' as GlyphColor,
  focus: 'focus-visible:outline-primary-foreground',
};

/** The user's bubble: a quiet neutral on the web; on the platform looks the
 * accent, with one tight corner toward its sender's side (iMessage and
 * Material alike). `glyph` and `focus` are for the button in it. */
const BUBBLE = byLook({
  phone: {
    shape:
      'rounded-(--radius-xl) rounded-br-(--radius-xs) px-4 py-3 bg-primary',
    text: 'text-body-lg font-body text-primary-foreground',
    ...ON_ACCENT,
  },
  web: {
    shape: 'rounded-(--radius-lg) px-3.5 py-2 bg-surface-bubble',
    text: 'text-body text-foreground',
    glyph: 'muted-foreground' as GlyphColor,
    focus: 'focus-visible:outline-ring',
  },
  ios: {
    shape:
      'rounded-(--radius-xl) rounded-br-(--radius-xs) px-3.5 py-2 bg-primary',
    text: 'text-ios-body font-regular text-primary-foreground',
    ...ON_ACCENT,
  },
  android: {
    shape:
      'rounded-(--radius-xl) rounded-br-(--radius-xs) px-4 py-2.5 bg-primary',
    text: 'text-m3-body-lg font-regular text-primary-foreground',
    ...ON_ACCENT,
  },
  macos: {
    shape:
      'rounded-(--radius-lg) rounded-br-(--radius-xs) px-3 py-1.5 bg-primary',
    text: 'text-mac-body font-regular text-primary-foreground',
    ...ON_ACCENT,
  },
  windows: {
    shape:
      'rounded-(--radius-md) rounded-br-(--radius-xs) px-3 py-2 bg-primary',
    text: 'text-win-body font-regular text-primary-foreground',
    ...ON_ACCENT,
  },
});

/** On the Desk's phone pages the Agent answers in a white bubble, its tight
 * corner toward the Agent's side. */
const REPLY_BUBBLE = deskPhone
  ? 'max-w-[94%] self-start rounded-(--radius-xl) rounded-bl-(--radius-xs) bg-card px-4 py-3'
  : 'self-stretch';

/** The Agent's reply reads as the page's own text, in the look's body
 * size. */
const REPLY = byLook({
  web: { root: 'text-body text-foreground', meta: 'text-caption' },
  ios: {
    root: 'text-ios-body font-regular text-foreground',
    meta: 'text-ios-footnote font-regular',
  },
  android: {
    root: 'text-m3-body-lg font-regular text-foreground',
    meta: 'text-m3-body-md font-regular',
  },
  macos: {
    root: 'text-mac-body font-regular text-foreground',
    meta: 'text-mac-callout font-regular',
  },
  windows: {
    root: 'text-win-body font-regular text-foreground',
    meta: 'text-win-caption font-regular',
  },
});

/**
 * One message of a conversation. The user's sits at the end in a
 * bubble; the Agent's reply fills the column as Markdown, as it streams
 * in.
 */
export function ChatMessage(props: ChatMessageProps): JSX.Element {
  return (
    <If
      when={props.role === 'user'}
      else={
        <View class="self-stretch items-start gap-2">
          <View class={REPLY_BUBBLE}>
            <ChatMarkdown
              class="self-stretch"
              markdown={props.text}
              root={REPLY.root}
              streaming={props.streaming === true}
              selectable
              streamingCaret={
                props.streaming ? (
                  <View
                    class="ml-1 size-2.5 rounded-full bg-muted-foreground animate-pulse motion-reduce:animate-none"
                    importantForAccessibility="no-hide-descendants"
                  />
                ) : undefined
              }
              onLinkPress={props.onLinkPress}
            />
          </View>
          {props.children}
          <Meta text={props.meta} />
        </View>
      }
    >
      <View class="self-stretch items-end gap-2">
        {/* No empty bubble over a message of pictures or files alone. */}
        <If when={props.text !== ''}>
          <Folded fold={props.fold}>
            <Text class={BUBBLE.text}>
              <If when={(props.mentions?.length ?? 0) > 0} else={props.text}>
                <Each
                  of={splitMentions(props.text, props.mentions ?? [])}
                  // A changed piece is another row: a row reads its own once.
                  key={(piece, index) => JSON.stringify([index, piece])}
                >
                  {(piece) => {
                    const part = piece();
                    return typeof part === 'string' ? (
                      part
                    ) : (
                      <Text class="font-heading underline">
                        {mentionText(part)}
                      </Text>
                    );
                  }}
                </Each>
              </If>
            </Text>
          </Folded>
        </If>
        {props.children}
        <Meta text={props.meta} />
      </View>
    </If>
  );
}

/** The user's bubble. A long message shows its beginning in it, with a
 * button under it that opens it. */
function Folded(props: {
  fold: ChatMessageProps['fold'];
  children: JSX.Element;
}): JSX.Element {
  const keepPlace = KeepPlaceContext();
  const long = signal(false);
  const closed = () => props.fold !== undefined && !props.fold.open;
  return (
    <>
      <View
        class={`${deskPhone ? 'max-w-[88%]' : 'max-w-[80%]'} ${BUBBLE.shape}`}
        selectable
      >
        <View class={closed() ? 'max-h-45 overflow-hidden' : ''}>
          <View
            // Its own height, whatever of it shows.
            class="shrink-0"
            onLayout={({ bounds }) =>
              long.set(bounds.size.height > FOLDED_HEIGHT + 1)
            }
          >
            {props.children}
          </View>
        </View>
        <If when={long() && props.fold?.inside ? props.fold : undefined}>
          {(fold) => (
            <BaseButton
              class={`h-7 items-center justify-center self-stretch rounded-(--radius-sm) focus-visible:outline-2 ${BUBBLE.focus}`}
              accessibilityLabel={
                fold().open ? fold().labels.close : fold().labels.open
              }
              onPress={() => keepPlace(() => fold().onToggle(), fold().open)}
            >
              <Glyph
                icon={fold().open ? IconChevronUp : IconChevronDown}
                size="sm"
                color={BUBBLE.glyph}
              />
            </BaseButton>
          )}
        </If>
      </View>
      <If when={long() && !props.fold?.inside ? props.fold : undefined}>
        {(fold) => (
          <Button
            label={fold().open ? fold().labels.close : fold().labels.open}
            icon={fold().open ? IconChevronUp : IconChevronDown}
            kind="subtle"
            size="sm"
            onPress={() => keepPlace(() => fold().onToggle(), fold().open)}
          />
        )}
      </If>
    </>
  );
}

function Meta(props: { text?: string }): JSX.Element {
  return (
    <If when={props.text}>
      {(text) => (
        <Text class={`${REPLY.meta} text-muted-foreground`}>{text()}</Text>
      )}
    </If>
  );
}
