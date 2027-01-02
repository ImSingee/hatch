import {
  Scroll,
  Text,
  View,
  effect,
  keyboardFrame,
  signal,
  untracked,
} from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { If } from '../core/control';
import {
  GroundContext,
  byLook,
  currentPane,
  deskPhone,
  look,
  mobileLook,
  pageInsets,
} from '../core/env';
import { HostedViewContext } from '../core/hosted-view';
import { BarActionsContext } from '../core/overlay';
import { SurfaceContext } from '../core/surface';
import { usePaint } from '../core/theme-scope';
import { ShellScopeContext, claimTitle } from '../core/shell';
import { BAR_TEXT, FOCUS_RING, GAP } from '../core/styles';
import { HeadingText } from '../display/Text';
import type { Space } from '../core/types';
import { Glyph } from '../icons/Icon';
import {
  IconArrowLeft,
  IconChevronLeft,
  IconLayoutSidebar,
} from '../icons/icons.gen';
import { IconButton } from '../input/Button';
import {
  BarBelowContext,
  BesideListContext,
  BottomChromeContext,
  PageNavContext,
  SidebarToggleContext,
} from '../navigation/nav-context';
import type { PageNav } from '../navigation/nav-context';
import { label } from '../core/labels';
import { SideStripContext } from '../navigation/side-strip';
import { GroundOffsetContext, PhoneGround, windowOffset } from './Ground';
import { PhonePageContext } from '../core/list-top';
import type { PhonePage } from '../core/list-top';

export type PageWidth = 'narrow' | 'default' | 'wide' | 'full';

export type PageProps = {
  /** The page's title, in sentence case. */
  title: string;
  /** One sentence under the title. */
  description?: string;
  /** Buttons at the end of the title row: at most one primary. */
  actions?: JSX.Element;
  children?: JSX.Element;
  /** The widest the content gets: `narrow` 672 points for forms and
   * settings, `default` 1024, `wide` 1280, `full` the pane. */
  width?: PageWidth;
  /** Space between the page's children; default `xl` (24 points). */
  gap?: Space;
  /** Hides the title row: for a page whose content starts with its own
   * heading, such as an empty state. Screen readers still read the title. */
  hideTitle?: boolean;
  /** `false`: the page does not scroll. Its content fills the pane under
   * the title row, in a column, kept clear of the bottom tab bar, the
   * home indicator and the keyboard: for a screen that scrolls a part of
   * its own, such as a chat's `ChatThread` above a pinned `Composer`.
   * Default `true`. */
  scroll?: boolean;
  /** Reads the page's content again when the user pulls it down, on iOS and
   * Android; the spinner stays until the promise settles. Give a refresh
   * button too where there is no pull: the web and the desktops. */
  onRefresh?: () => Promise<unknown>;
};

const WIDTH: Record<PageWidth, string> = {
  narrow: 'max-w-2xl',
  default: 'max-w-5xl',
  wide: 'max-w-7xl',
  full: 'max-w-none',
};

/** The page on the web and the desktops: the Desk's title row; macOS's
 * 22-point title and Fluent's 28-point page title, with Fluent's back
 * arrow. iOS and Android draw their own bars. */
const DESK_PAGE = byLook({
  web: {
    frame: 'w-full self-center px-4 py-5 sm:px-6 sm:py-6 lg:px-8',
    title: 'text-section sm:text-title text-foreground text-balance',
    description: 'text-body text-muted-foreground text-pretty',
    backInset: '-ml-2 pointer-coarse:-ml-3',
    back: IconChevronLeft,
  },
  ios: null,
  android: null,
  macos: {
    frame: 'w-full self-center px-5 py-4 sm:px-6 sm:py-5',
    title:
      'text-mac-title-1 font-bold tracking-normal text-foreground text-balance',
    description: 'text-mac-body font-regular text-muted-foreground text-pretty',
    backInset: '-ml-1',
    back: IconChevronLeft,
  },
  windows: {
    frame: 'w-full self-center px-5 py-5 sm:px-8 sm:py-6',
    title:
      'text-win-title font-semibold tracking-normal text-foreground text-balance',
    description: 'text-win-body font-regular text-muted-foreground text-pretty',
    backInset: '-ml-1',
    back: IconArrowLeft,
  },
});

/**
 * The button that hides and shows an `AppShell`'s sidebar on macOS, at the
 * start of a title row; nothing elsewhere. Internal: `Page` and
 * `ListDetailPage` draw it.
 */
export function SidebarToggleButton(): JSX.Element {
  const sidebar = SidebarToggleContext();
  return (
    <>
      {sidebar?.available() ? (
        <View class="-ml-1">
          <IconButton
            icon={IconLayoutSidebar}
            label={
              sidebar.shown() ? label('hideSidebar') : label('showSidebar')
            }
            onPress={sidebar.toggle}
          />
        </View>
      ) : null}
    </>
  );
}

/**
 * One screen of the App: a scrolling body with the title row. In a
 * `NavStack` above its first page, the title row starts with a back button.
 * While it is shown (the selected section, the top of its stack) its title
 * is the App's title in the shell; the deepest shown page wins.
 *
 * On iOS the first page of a stack shows a large title that scrolls with
 * the content, and a page above it a navigation bar: back with the title of
 * the page it leads to, the title in the middle, the actions at the end. On
 * Android every page has a top app bar. On macOS the title row starts with
 * the button that hides the `AppShell`'s sidebar.
 *
 * With `scroll={false}` the body does not scroll: the title stays in the
 * bar (on iOS the inline title, never the large one) and the content fills
 * the rest of the pane.
 */
export function Page(props: PageProps): JSX.Element {
  const nav = PageNavContext();
  const scope = ShellScopeContext();
  const own = { ...scope, depth: scope.depth + 1 };
  claimTitle(own, () => props.title);
  const insets = pageInsets(currentPane());
  const paint = usePaint();
  const onGround = GroundContext();
  const fill = () =>
    onGround() && nav?.canGoBack() !== true ? '' : 'bg-surface-window';
  if (mobileLook) {
    effect(() => nav?.nameTitle?.(() => props.title));
    return (
      <ShellScopeContext.Provider value={own}>
        <SurfaceContext.Provider value="background">
          {deskPhone ? (
            <DeskPhonePage {...props} nav={nav} />
          ) : look === 'ios' ? (
            <IosPage {...props} nav={nav} />
          ) : (
            <AndroidPage {...props} nav={nav} />
          )}
        </SurfaceContext.Provider>
      </ShellScopeContext.Provider>
    );
  }
  if (props.scroll === false) {
    const sidebarToggle = SidebarToggleContext();
    return (
      <ShellScopeContext.Provider value={own}>
        <View
          class={paint(`flex-1 self-stretch ${fill()} ${insets.topClass()}`)}
          style={insets.topStyle()}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no fieldset; the role is its group.
          role="group"
          accessibilityLabel={props.title}
        >
          {/* With its title hidden, the bar shows only for its buttons, back
              and the sidebar's; else there is no bar. */}
          <If
            when={
              !props.hideTitle ||
              sidebarToggle?.available() === true ||
              nav?.canGoBack() === true
            }
          >
            <View class={paint('self-stretch border-b border-hairline')}>
              <View
                class={`${(DESK_PAGE as DeskPage).frame} ${WIDTH[props.width ?? 'default']}`}
              >
                <DeskTitleRow {...props} nav={nav} />
              </View>
            </View>
          </If>
          <FillBody page={props}>{props.children}</FillBody>
        </View>
      </ShellScopeContext.Provider>
    );
  }
  return (
    <ShellScopeContext.Provider value={own}>
      <Scroll
        class={paint(`flex-1 self-stretch ${fill()}`)}
        contentClass={`grow ${insets.topClass()} ${insets.bottomClass()}`}
        contentStyle={{ ...insets.topStyle(), ...insets.bottomStyle() }}
        keyboardShouldPersistTaps="handled"
        accessibilityLabel={props.title}
      >
        <View
          class={[
            (DESK_PAGE as DeskPage).frame,
            WIDTH[props.width ?? 'default'],
            GAP[props.gap ?? 'xl'],
          ].join(' ')}
        >
          <DeskTitleRow {...props} nav={nav} />
          {props.children}
        </View>
      </Scroll>
    </ShellScopeContext.Provider>
  );
}

type DeskPage = NonNullable<typeof DESK_PAGE>;

/** Back in the title row on the web and the desktops, on a pushed page. */
function DeskBack(props: { nav: PageNav | null }): JSX.Element {
  const style = DESK_PAGE as DeskPage;
  return (
    <>
      {props.nav?.canGoBack() ? (
        <View class={style.backInset}>
          <IconButton
            icon={style.back}
            label={label('back')}
            onPress={props.nav.back}
          />
        </View>
      ) : null}
    </>
  );
}

/** The title row on the web and the desktops: the sidebar toggle, back,
 * the title and its description, and the actions. */
function DeskTitleRow(props: PageProps & { nav: PageNav | null }): JSX.Element {
  const style = DESK_PAGE as DeskPage;
  const paint = usePaint();
  const sidebar = SidebarToggleContext();
  return (
    <>
      {props.hideTitle ? (
        sidebar?.available() || props.nav?.canGoBack() ? (
          <View class="flex-row items-center gap-3">
            <SidebarToggleButton />
            <DeskBack nav={props.nav} />
          </View>
        ) : null
      ) : (
        <View class="flex-row flex-wrap items-start gap-3">
          <SidebarToggleButton />
          <DeskBack nav={props.nav} />
          <View class="min-w-48 flex-1 gap-1">
            <HeadingText level={1} class={style.title}>
              {props.title}
            </HeadingText>
            {props.description ? (
              <Text class={paint(style.description)}>{props.description}</Text>
            ) : null}
          </View>
          {props.actions ? (
            <View class="flex-row flex-wrap items-center gap-2">
              {props.actions}
            </View>
          ) : null}
        </View>
      )}
    </>
  );
}

/**
 * The body of a page that does not scroll: its content in a column that
 * takes the rest of the pane, then the room the bottom of the screen
 * needs. While the software keyboard is up that is the keyboard's height,
 * else the shell's bottom bar (iOS's floating tab bar) and the home
 * indicator. A host's view in it may see to the keyboard itself
 * (`holdsHostedView`).
 */
function FillBody(props: {
  page: PageProps;
  children?: JSX.Element;
}): JSX.Element {
  const bottom = BottomChromeContext();
  // A bar below the page (Android's and the web's bottom bar in an
  // `AppShell`) holds the safe area under it, and the keyboard covers it
  // first: the page keeps only the part of the keyboard above the bar.
  const below = BarBelowContext();
  const insets = pageInsets(currentPane());
  const how = PhonePageContext();
  const under = how.underBar === true;
  const strip = SideStripContext();
  /** An App beside the strip runs on to the display's end. */
  const whole = () =>
    hosted() > 0 && how.iconActions === true && strip?.on() === true;
  const hosted = signal(0);
  const hold = () => {
    hosted.set(untracked(hosted) + 1);
    return () => hosted.set(untracked(hosted) - 1);
  };
  const keyboard = () => (hosted() > 0 ? 0 : keyboardFrame().height);
  return (
    <View
      class={`w-full flex-1 self-center ${WIDTH[props.page.width ?? 'default']}`}
    >
      <HostedViewContext.Provider value={hold}>
        {props.children}
      </HostedViewContext.Provider>
      <If
        when={below() > 0}
        else={
          <If
            when={keyboard() > 0}
            else={
              under || whole() ? null : (
                <View class={insets.bottomClass()} style={insets.bottomStyle()}>
                  <View class={bottom()} />
                </View>
              )
            }
          >
            <View class="pb-[env(keyboard-inset-height)]" />
          </If>
        }
      >
        <View style={{ height: Math.max(0, keyboard() - below()) }} />
      </If>
    </View>
  );
}

/** Around a platform page's content: on the Desk's phone pages the sheets
 * sit 16 points in and the words 20. */
const BODY_FRAME = deskPhone
  ? 'w-full self-center px-4 pb-8 sm:px-6 lg:px-8'
  : 'w-full self-center px-5 pb-5 sm:px-6 lg:px-8';

type PlatformPageProps = PageProps & { nav: PageNav | null };

/**
 * The scrolling body of a platform page, clear of the bottom chrome. It has
 * no name of its own: iOS's accessibility tree, as tools outside the App read
 * it, ends at a scroll view that has one, and a screen reader does not say
 * it. The page's heading names the page, else the page itself (`hideTitle`).
 */
function PlatformBody(props: {
  page: PageProps;
  children?: JSX.Element;
}): JSX.Element {
  const bottom = BottomChromeContext();
  const insets = pageInsets(currentPane());
  const refreshing = signal(false);
  const refresh = () => {
    if (untracked(refreshing)) return;
    refreshing.set(true);
    const done = () => refreshing.set(false);
    props.page.onRefresh?.().then(done, done);
  };
  return (
    <Scroll
      class="flex-1 self-stretch"
      refreshing={refreshing()}
      onRefresh={props.page.onRefresh ? refresh : undefined}
      contentClass={`grow ${insets.bottomClass()}`}
      contentStyle={insets.bottomStyle()}
      keyboardShouldPersistTaps="handled"
    >
      <View
        class={[
          BODY_FRAME,
          WIDTH[props.page.width ?? 'default'],
          GAP[props.page.gap ?? 'xl'],
        ].join(' ')}
      >
        {props.children}
      </View>
      <View class={bottom()} />
    </Scroll>
  );
}

/** The actions at the end of a platform page's bar. */
function BarActions(props: { children?: JSX.Element }): JSX.Element {
  return (
    <BarActionsContext.Provider value>
      {/* It gives way before it overflows the bar: a long action (a menu
          named by what it shows) is cut short instead. */}
      <View class="min-w-0 shrink flex-row items-center gap-1">
        {props.children}
      </View>
    </BarActionsContext.Provider>
  );
}

/** The widest iOS back button, its label included (UIKit's back title
 * stops near here), and the narrowest it gets beside a long title. */
const IOS_BACK_MAX = 144;
const IOS_BACK_MIN = 88;
/** The bar's padding at the start, and the gap kept before the title. */
const IOS_BAR_INSET = 8;
const IOS_TITLE_GAP = 4;

/** How wide the iOS back button may be in a bar `bar` points wide whose
 * centred title is `title` points wide: as wide as it is anywhere
 * (`IOS_BACK_MAX`) unless it would reach the title, then it stops before
 * it, down to the start of the title's area. `inset` is the bar's padding at
 * the start. */
export function iosBackWidth(
  bar: number,
  title: number,
  inset = IOS_BAR_INSET,
): number {
  const free = (bar - title) / 2 - inset - IOS_TITLE_GAP;
  return Math.max(IOS_BACK_MIN, Math.min(IOS_BACK_MAX, free));
}

/** iOS's back button: a chevron and the title of the page it leads to. */
function IosBack(props: { nav: PageNav; maxWidth: number }): JSX.Element {
  const paint = usePaint();
  const text = () => props.nav.backLabel?.() ?? label('back');
  return (
    <BaseButton
      onPress={props.nav.back}
      // The same name as on every look; the title it shows is the hint.
      accessibilityLabel={label('back')}
      accessibilityHint={text()}
      // A long label truncates where it would run under the title.
      style={{ maxWidth: props.maxWidth }}
      class={paint(
        `h-11 flex-row items-center gap-0.5 rounded-(--radius-md) pr-2 active:opacity-50 ${FOCUS_RING}`,
      )}
    >
      <Glyph icon={IconChevronLeft} size="2xl" color="primary-strong" />
      <Text
        maxFontSizeMultiplier={BAR_TEXT}
        class={paint(
          'shrink truncate text-ios-body font-regular text-primary-strong',
        )}
      >
        {text()}
      </Text>
    </BaseButton>
  );
}

function IosPage(props: PlatformPageProps): JSX.Element {
  const paint = usePaint();
  const pushed = () => props.nav?.canGoBack() === true;
  // A page that does not scroll has no large title to scroll away: it
  // names itself in the bar, as a pushed page does.
  const fill = props.scroll === false;
  const inline = () => pushed() || fill;
  const bar = () => inline() || props.actions !== undefined;
  // An iPad window's controls over the page's corner: the bar, level with
  // them, starts after them; without a bar the content starts below them.
  const pane = currentPane();
  const insets = pageInsets(pane);
  const inset = () => pane.corner()?.right ?? IOS_BAR_INSET;
  // The bar's width and its title's, which the back button keeps clear of.
  const barWidth = signal(0);
  const titleWidth = signal(0);
  const backWidth = () =>
    barWidth() > 0
      ? iosBackWidth(barWidth(), titleWidth(), inset())
      : IOS_BACK_MAX;
  return (
    <View
      class={paint('flex-1 self-stretch bg-background')}
      role={props.hideTitle ? 'group' : undefined}
      accessibilityLabel={props.hideTitle ? props.title : undefined}
    >
      {bar() ? (
        <View class={insets.topClass()} style={insets.topStyle()}>
          <View
            class="h-11 flex-row items-center px-2"
            style={{ paddingLeft: inset() }}
            onLayout={(event) => barWidth.set(event.bounds.size.width)}
          >
            {pushed() && props.nav ? (
              <IosBack nav={props.nav} maxWidth={backWidth()} />
            ) : null}
            {inline() && !props.hideTitle ? (
              // Centred while it fits between the narrowest back button and
              // the end's room, else moved over before it is cut short.
              <View class="pointer-events-none absolute inset-0 flex-row items-center">
                <View
                  class="flex-1"
                  style={{ minWidth: inset() + IOS_BACK_MIN }}
                />
                <View
                  class="min-w-0 shrink"
                  onLayout={(event) => titleWidth.set(event.bounds.size.width)}
                >
                  <HeadingText
                    level={1}
                    maxScale={BAR_TEXT}
                    class="truncate text-ios-body font-semibold tracking-normal text-foreground"
                  >
                    {props.title}
                  </HeadingText>
                </View>
                <View
                  class="flex-1"
                  style={{ minWidth: IOS_BAR_INSET + IOS_BACK_MIN }}
                />
              </View>
            ) : null}
            <View class="flex-1" />
            {props.actions ? <BarActions>{props.actions}</BarActions> : null}
          </View>
        </View>
      ) : (
        <View
          class={pane.corner() ? '' : insets.topClass()}
          style={
            pane.corner()
              ? { height: pane.corner()?.bottom }
              : insets.topStyle()
          }
        />
      )}
      {fill ? (
        <>
          {props.description ? (
            <Text
              class={paint(
                'px-5 pb-2 text-ios-subhead font-regular text-muted-foreground text-pretty',
              )}
            >
              {props.description}
            </Text>
          ) : null}
          <FillBody page={props}>{props.children}</FillBody>
        </>
      ) : (
        <PlatformBody page={props}>
          {pushed() || props.hideTitle ? null : (
            <View class={`gap-1 ${bar() ? '' : 'pt-3'}`}>
              <HeadingText
                level={1}
                class="text-ios-large-title font-bold text-foreground text-balance"
              >
                {props.title}
              </HeadingText>
              {props.description ? (
                <Text
                  class={paint(
                    'text-ios-subhead font-regular text-muted-foreground text-pretty',
                  )}
                >
                  {props.description}
                </Text>
              ) : null}
            </View>
          )}
          {pushed() && props.description ? (
            <Text
              class={paint(
                'pt-2 text-ios-subhead font-regular text-muted-foreground text-pretty',
              )}
            >
              {props.description}
            </Text>
          ) : null}
          {props.children}
        </PlatformBody>
      )}
    </View>
  );
}

function AndroidPage(props: PlatformPageProps): JSX.Element {
  const paint = usePaint();
  const insets = pageInsets(currentPane());
  const pushed = () => props.nav?.canGoBack() === true;
  return (
    <View
      class={paint('flex-1 self-stretch bg-background')}
      role={props.hideTitle ? 'group' : undefined}
      accessibilityLabel={props.hideTitle ? props.title : undefined}
    >
      <View class={insets.topClass()} style={insets.topStyle()}>
        <View
          class={`min-h-16 flex-row items-center gap-1 pr-3 ${pushed() ? 'pl-1' : 'pl-5'}`}
        >
          {pushed() && props.nav ? (
            <IconButton
              icon={IconArrowLeft}
              label={label('back')}
              onPress={props.nav.back}
            />
          ) : null}
          <View class="flex-1">
            {props.hideTitle ? null : (
              <HeadingText
                level={1}
                class="truncate text-m3-title-lg font-medium tracking-normal text-foreground"
              >
                {props.title}
              </HeadingText>
            )}
          </View>
          {props.actions ? <BarActions>{props.actions}</BarActions> : null}
        </View>
      </View>
      {props.scroll === false ? (
        <>
          {props.description ? (
            <Text
              class={paint(
                'px-5 pb-2 text-m3-body-md font-regular text-muted-foreground text-pretty',
              )}
            >
              {props.description}
            </Text>
          ) : null}
          <FillBody page={props}>{props.children}</FillBody>
        </>
      ) : (
        <PlatformBody page={props}>
          {props.description ? (
            <Text
              class={paint(
                'text-m3-body-md font-regular text-muted-foreground text-pretty',
              )}
            >
              {props.description}
            </Text>
          ) : null}
          {props.children}
        </PlatformBody>
      )}
    </View>
  );
}

/**
 * A page of a shell UI in the Desk's design on iOS and Android (`deskPhone`):
 * the title stands on the ground, large, with the actions beside it, and
 * scrolls with the content. A line over the title says what a first page is
 * about (the date). A pushed page has a bar for back and its actions; one
 * that does not scroll names itself there.
 */
function DeskPhonePage(props: PlatformPageProps): JSX.Element {
  const paint = usePaint();
  const pushed = () => props.nav?.canGoBack() === true;
  const fill = props.scroll === false;
  const beside = BesideListContext();
  const how = PhonePageContext();
  const ios = look === 'ios';
  const over = () => !pushed() || how.eyebrow === true;
  const inline = () => fill && !props.hideTitle && (pushed() || beside);
  const scope = ShellScopeContext();
  const groundAt = GroundOffsetContext();
  // Back stands in the strip beside the page where there is one: what is left
  // for a bar is a title of one line, and its actions.
  const strip = SideStripContext();
  const aside = () => strip?.on() === true;
  /** An App: its controls are in the strip too, and it has the page whole. */
  const stacked = () => aside() && pushed() && how.iconActions === true;
  const bar = () => (inline() && !stacked()) || (pushed() && !aside());
  const ground = () => !how.plain && !inline();
  const pane = currentPane();
  const insets = pageInsets(pane);
  const inset = () => pane.corner()?.right ?? (ios ? 16 : IOS_BAR_INSET);
  const actions = () =>
    props.actions ? <BarActions>{props.actions}</BarActions> : null;
  /** On iOS the title is in the middle of a bar with Back. */
  const centred = () => ios && pushed() && !aside();
  const backButton = () => (
    <IconButton
      kind={ios ? 'default' : 'subtle'}
      icon={ios ? IconChevronLeft : IconArrowLeft}
      label={label('back')}
      onPress={() => props.nav?.back()}
    />
  );
  const controls = () => (
    <>
      {backButton()}
      {how.iconActions && props.actions ? (
        <View class="items-center rounded-full border border-hairline bg-card">
          {props.actions}
        </View>
      ) : null}
    </>
  );
  strip?.page({
    depth: scope.depth,
    shown: () => scope.active(),
    ground,
    controls: () => (pushed() ? controls : null),
  });
  const small = 'text-ios-footnote font-body text-muted-foreground';
  /** One word that would break beside the actions ("Notifications"). */
  const long = () =>
    (!pushed() || aside()) &&
    Boolean(props.actions) &&
    props.title.split(/\s/).some((word) => word.length > 11);
  /** How wide the actions in the bar are: a long title ends before them. */
  const pill = signal(0);
  /** Between the bar and the large words under it: less where a small line
   * stands over them. */
  const lead = () => {
    if (!pushed() || aside()) return 'pt-3.5';
    return props.description && over() ? 'pt-2' : 'pt-5';
  };
  const masthead = () => (
    <View class={`flex-row items-end gap-3 px-1 ${lead()}`}>
      <View class="min-w-0 flex-1 gap-1">
        {props.description && over() ? (
          <Text class={paint(`${small} line-clamp-2`)}>
            {props.description}
          </Text>
        ) : null}
        <HeadingText
          level={1}
          maxScale={long() ? 1.2 : 1.6}
          class={`${how.eyebrow ? '' : 'line-clamp-3'} ${long() ? 'text-ios-title-1' : 'text-ios-large-title'} text-foreground`}
        >
          {props.title}
        </HeadingText>
        {props.description && !over() ? (
          <Text class={paint(`${small} text-pretty`)}>{props.description}</Text>
        ) : null}
      </View>
      {(pushed() && !aside()) || stacked() ? null : actions()}
    </View>
  );
  return (
    <View
      class={paint('flex-1 self-stretch overflow-hidden bg-background')}
      role={props.hideTitle || stacked() ? 'group' : undefined}
      accessibilityLabel={
        props.hideTitle || stacked() ? props.title : undefined
      }
    >
      {ground() ? (
        <PhoneGround
          offset={() => (aside() ? windowOffset(groundAt()) : null)}
        />
      ) : null}
      {bar() ? (
        <View class={insets.topClass()} style={insets.topStyle()}>
          <View
            class={`flex-row items-center ${ios ? 'h-13 gap-2 px-4' : 'h-12 gap-1 px-2'}`}
            style={{ paddingLeft: inset() }}
          >
            {pushed() && !aside() ? (
              // On iOS as wide as what is at the other end, where there is
              // room: the title stays in the middle.
              <View class={ios ? 'min-w-11 flex-1 items-start' : ''}>
                {backButton()}
              </View>
            ) : null}
            <View
              class={`min-w-0 ${centred() ? 'shrink' : pushed() && !ios ? 'flex-1' : 'flex-1 pl-3'}`}
            >
              {inline() ? (
                <HeadingText
                  level={1}
                  maxScale={BAR_TEXT}
                  class={`truncate text-ios-body font-heading text-foreground ${centred() ? 'text-center' : ''}`}
                >
                  {props.title}
                </HeadingText>
              ) : null}
            </View>
            {!centred() ? (
              stacked() ? null : (
                actions()
              )
            ) : props.actions ? (
              <View
                class="flex-1 items-end"
                style={{ minWidth: pill() || undefined }}
              >
                {/* One white pill behind them, as the back button has. */}
                <View
                  class="shrink-0 rounded-full border border-hairline bg-card"
                  onLayout={(event) => pill.set(event.bounds.size.width)}
                >
                  {actions()}
                </View>
              </View>
            ) : (
              <View class="min-w-11 flex-1" />
            )}
          </View>
        </View>
      ) : (
        <View
          class={pane.corner() ? '' : insets.topClass()}
          style={
            pane.corner()
              ? { height: pane.corner()?.bottom }
              : insets.topStyle()
          }
        />
      )}
      {fill ? (
        <>
          {inline() && props.description ? (
            <Text class={paint(`px-5 pb-2 ${small} text-pretty`)}>
              {props.description}
            </Text>
          ) : null}
          {inline() || props.hideTitle ? null : (
            <View class="px-4 pb-3">{masthead()}</View>
          )}
          <FillBody page={props}>{props.children}</FillBody>
        </>
      ) : (
        <PlatformBody page={props}>
          {how.second ? (
            <TwoParts second={how.second} gap={props.gap}>
              {props.hideTitle ? null : masthead()}
              {props.children}
            </TwoParts>
          ) : (
            <>
              {props.hideTitle ? null : masthead()}
              {props.children}
            </>
          )}
        </PlatformBody>
      )}
    </View>
  );
}

/** A page's content, and what follows it: beside it over a fold. Both stay as
 * they are while the display folds. */
function TwoParts(props: {
  second: NonNullable<PhonePage['second']>;
  gap?: Space;
  children?: JSX.Element;
}): JSX.Element {
  const split = () => props.second.split();
  return (
    <View
      class={`self-stretch ${split() ? 'flex-row items-start' : `flex-col ${GAP[props.gap ?? 'xl']}`}`}
    >
      <View
        class={`${split() ? '' : 'self-stretch'} ${GAP[props.gap ?? 'xl']}`}
        // Less the page's own gutter.
        style={{ width: split() ? (split()?.leading ?? 0) - 16 : undefined }}
      >
        {props.children}
      </View>
      <View
        class={split() ? 'min-w-0 flex-1 pt-3.5' : 'self-stretch'}
        style={{ marginLeft: split()?.gutter ?? 0 }}
      >
        {untracked(() => props.second.content())}
      </View>
    </View>
  );
}
