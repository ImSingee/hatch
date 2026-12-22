/**
 * The central server's announcements (contract 1.9,
 * `docs/central-server-protocol.md`): a strip above every screen, signed in
 * or in the instance picker, that opens their text. The user cannot dismiss
 * it: the host takes an announcement away when it ends or is withdrawn.
 */
import { Scroll, Text as NshText, View, computed, effect, safeArea } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Button,
  Each,
  Heading,
  Icon,
  IconAlertTriangle,
  IconChevronRight,
  IconSpeakerphone,
  If,
  Sheet,
  Stack,
  Toast,
  signal,
} from '@hatch/ui';
import {
  ListTopContext,
  MarkdownDocument,
  PaneLayout,
  WrapLabelsContext,
  currentPane,
  windowSides,
} from '@hatch/ui/surfaces';
import { announcementText, isWebLink } from '../core/announcements';
import type { HostAnnouncement } from '../host/contract';
import { errorText, isCancelled } from './context';

type Links = {
  /** Opens a web page outside the UI. */
  openUrl: (url: string) => Promise<void>;
};

type Languages = {
  /** The user's languages, most preferred first. */
  languages: () => readonly string[];
};

/** Opens a link of an announcement: a web page, and nothing else. */
function open(props: Links, url: string): void {
  if (!isWebLink(url)) return;
  props.openUrl(url).catch((error: unknown) => {
    if (!isCancelled(error))
      Toast.error(t('announcements.linkFailed'), errorText(error));
  });
}

/** One announcement in the sheet: its title, its Markdown and its links. */
function Announcement(
  props: Links & Languages & { announcement: () => HostAnnouncement },
) {
  return (
    <Stack gap="sm">
      <Heading level={3}>
        {announcementText(props.announcement().title, props.languages())}
      </Heading>
      <MarkdownDocument onLinkPress={(href) => open(props, href)}>
        {announcementText(props.announcement().body, props.languages())}
      </MarkdownDocument>
      <Each of={props.announcement().actions}>
        {(action) => (
          // The whole label: the protocol allows more than one line.
          <WrapLabelsContext.Provider value>
            <Button
              fullWidth
              label={announcementText(action().label, props.languages())}
              onPress={() => open(props, action().url)}
            />
          </WrapLabelsContext.Provider>
        )}
      </Each>
    </Stack>
  );
}

/** The strip: the most urgent announcement's title, over the window's top
 * inset and level with an iPad window's controls. */
function Strip(
  props: Languages & {
    announcements: () => readonly HostAnnouncement[];
    onPress: () => void;
    /** The sides on which the pane ends at the window's edge margin
     * (`Root`), which the strip then covers too. */
    bleed?: () => { left: boolean; right: boolean };
  },
) {
  const pane = currentPane();
  const left = () => (props.bleed?.().left ? windowSides().left : 0);
  const right = () => (props.bleed?.().right ? windowSides().right : 0);
  /** The room past a fold: the text ends before it. */
  const past = () => {
    const fold = pane.fold();
    return fold ? pane.width() - fold.x : 0;
  };
  const critical = () => props.announcements()[0]?.severity === 'critical';
  const text = () => {
    const [first, ...rest] = props.announcements();
    if (!first) return '';
    const title = announcementText(first.title, props.languages());
    return rest.length === 0
      ? title
      : t('announcements.more', { title, count: String(rest.length) });
  };
  const ink = () =>
    critical() ? 'text-danger-tint-foreground' : 'text-warning-tint-foreground';
  return (
    <View
      // Over the content, which reaches under the strip by the top inset.
      class={`z-10 self-stretch ${critical() ? 'bg-danger-tint' : 'bg-warning-tint'}`}
      style={{
        // To the window's edges, past the margins `Root` keeps at its sides.
        marginLeft: -left(),
        marginRight: -right(),
        paddingLeft: left() + (pane.corner()?.right ?? 0),
        paddingRight: right() + past(),
        paddingTop: safeArea().top,
        minHeight: pane.corner()?.bottom ?? 0,
      }}
    >
      <BaseButton
        onPress={props.onPress}
        accessibilityLabel={text()}
        class="min-h-11 flex-row items-center gap-2.5 px-4 py-2 active:opacity-70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <Icon
          icon={critical() ? IconAlertTriangle : IconSpeakerphone}
          tone={critical() ? 'danger' : 'warning'}
        />
        <NshText
          class={`min-w-0 flex-1 text-body font-semibold line-clamp-2 ${ink()}`}
        >
          {text()}
        </NshText>
        <Icon
          icon={IconChevronRight}
          tone={critical() ? 'danger' : 'warning'}
        />
      </BaseButton>
    </View>
  );
}

/**
 * The screens of a pane (`children`), with the strip above them while there
 * is something announced. They stay as they are when it comes and goes.
 *
 * The strip is never over an App: while the screens show one (`appShown`)
 * it is above the list beside the App, or nowhere where the App has the
 * whole pane.
 *
 * Every page keeps clear of the window's top inset itself, by the root
 * view's inset, which the strip has already covered: the screens start that
 * much further up, under the strip, so a page's own margin does not show as
 * a gap below it.
 */
export function BelowAnnouncements(
  props: Links &
    Languages & {
      announcements: () => readonly HostAnnouncement[];
      /** The screens show an App itself. */
      appShown?: () => boolean;
      /** An App has the window's right side, beside the screens. */
      beside?: () => boolean;
      children?: JSX.Element;
    },
) {
  const pane = currentPane();
  const any = computed(() => props.announcements().length > 0);
  const over = computed(() => any() && !props.appShown?.());
  const reading = signal(false);
  // The last one went while its text was open: so does the text, and the
  // next one does not open on its own.
  effect(() => {
    if (!any()) reading.set(false);
  });
  return (
    <View class="flex-1 self-stretch">
      <If when={over()}>
        <Strip
          announcements={props.announcements}
          languages={props.languages}
          onPress={() => reading.set(true)}
          bleed={() => ({ left: true, right: !props.beside?.() })}
        />
      </If>
      <View
        class="flex-1 self-stretch"
        style={{ marginTop: over() ? -safeArea().top : 0 }}
      >
        <ListTopContext.Provider
          value={{
            shown: () => any() && !over(),
            content: () => (
              <Strip
                announcements={props.announcements}
                languages={props.languages}
                onPress={() => reading.set(true)}
              />
            ),
          }}
        >
          <PaneLayout width={pane.width} fold={pane.fold} corner={!over()}>
            {props.children}
          </PaneLayout>
        </ListTopContext.Provider>
      </View>
      <Sheet
        open={reading()}
        onOpenChange={(shown) => reading.set(shown)}
        title={t('announcements.title')}
      >
        {/* As tall as the text while it fits, then the sheet's height; to
            the sheet's bottom edge, over its padding. */}
        <Scroll class="-mb-6 min-h-0 shrink grow-0 self-stretch">
          <View class="pb-[env(safe-area-inset-bottom)]">
            <View class="pb-6">
              <Stack gap="xl">
                <Each of={props.announcements()} key={(item) => item.id}>
                  {(item) => (
                    <Announcement
                      announcement={item}
                      languages={props.languages}
                      openUrl={props.openUrl}
                    />
                  )}
                </Each>
              </Stack>
            </View>
          </View>
        </Scroll>
      </Sheet>
    </View>
  );
}
