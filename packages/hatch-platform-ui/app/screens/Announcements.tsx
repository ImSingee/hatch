/**
 * The central server's announcements (contract 1.9,
 * `docs/central-server-protocol.md`): a strip above every screen, signed in
 * or in the instance picker, that opens their text. The user cannot dismiss
 * it: the host takes an announcement away when it ends or is withdrawn.
 */
import { Text as NshText, View, computed, effect, locale, safeArea } from 'nsh';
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
import * as CardUi from '@hatch/ui/card';
import { PaneLayout, windowCorner, windowSides } from '@hatch/ui/surfaces';
import type { PaneFold } from '@hatch/ui/surfaces';
import { announcementText, isWebLink } from '../core/announcements';
import type { HostAnnouncement } from '../host/contract';
import { errorText, isCancelled } from './context';

type Links = {
  /** Opens a web page outside the UI. */
  openUrl: (url: string) => Promise<void>;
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
function Announcement(props: Links & { announcement: () => HostAnnouncement }) {
  return (
    <Stack gap="sm">
      <Heading level={3}>
        {announcementText(props.announcement().title, locale())}
      </Heading>
      <CardUi.Card onLinkPress={(href) => open(props, href)}>
        <CardUi.Markdown>
          {announcementText(props.announcement().body, locale())}
        </CardUi.Markdown>
      </CardUi.Card>
      <Each of={props.announcement().actions}>
        {(action) => (
          <Button
            fullWidth
            label={announcementText(action().label, locale())}
            onPress={() => open(props, action().url)}
          />
        )}
      </Each>
    </Stack>
  );
}

/** The strip: the most urgent announcement's title, over the window's top
 * inset and level with an iPad window's controls. */
function Strip(props: {
  announcements: () => readonly HostAnnouncement[];
  onPress: () => void;
}) {
  const critical = () => props.announcements()[0]?.severity === 'critical';
  const text = () => {
    const [first, ...rest] = props.announcements();
    if (!first) return '';
    const title = announcementText(first.title, locale());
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
        marginLeft: -windowSides().left,
        marginRight: -windowSides().right,
        paddingLeft: windowSides().left + (windowCorner()?.right ?? 0),
        paddingRight: windowSides().right,
        paddingTop: safeArea().top,
        minHeight: windowCorner()?.bottom ?? 0,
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
 * The window's screens (`children`), with the strip above them while there
 * is something announced. They stay as they are when it comes and goes.
 *
 * Every page keeps clear of the window's top inset itself, by the root
 * view's inset, which the strip has already covered: the screens start that
 * much further up, under the strip, so a page's own margin does not show as
 * a gap below it.
 */
export function BelowAnnouncements(
  props: Links & {
    announcements: () => readonly HostAnnouncement[];
    /** The pane the screens lay out in. */
    width: () => number;
    fold: () => PaneFold | null;
    children?: JSX.Element;
  },
) {
  const any = computed(() => props.announcements().length > 0);
  const reading = signal(false);
  // The last one went while its text was open: so does the text, and the
  // next one does not open on its own.
  effect(() => {
    if (!any()) reading.set(false);
  });
  return (
    <View class="flex-1 self-stretch">
      <If when={any()}>
        <Strip
          announcements={props.announcements}
          onPress={() => reading.set(true)}
        />
      </If>
      <View
        class="flex-1 self-stretch"
        style={{ marginTop: any() ? -safeArea().top : 0 }}
      >
        <PaneLayout width={props.width} fold={props.fold} corner={!any()}>
          {props.children}
        </PaneLayout>
      </View>
      <Sheet
        open={reading()}
        onOpenChange={(shown) => reading.set(shown)}
        title={t('announcements.title')}
      >
        <Stack gap="xl">
          <Each of={props.announcements()} key={(item) => item.id}>
            {(item) => (
              <Announcement announcement={item} openUrl={props.openUrl} />
            )}
          </Each>
        </Stack>
      </Sheet>
    </View>
  );
}
