/**
 * The central server's announcements
 * (`docs/central-server-protocol.md`): a strip above every screen, signed in
 * or in the instance picker, that opens their text. The user cannot dismiss
 * it: the host takes an announcement away when it ends or is withdrawn.
 */
import { Scroll, Text as NshText, View, computed, effect, safeArea } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Icon,
  IconAlertTriangle,
  IconChevronRight,
  IconSpeakerphone,
  If,
  Sheet,
  signal,
} from '@hatch/ui';
import {
  ListTopContext,
  PaneLayout,
  currentPane,
  windowSides,
} from '@hatch/ui/surfaces';
import { announcementText } from '../core/announcements';
import type { HostAnnouncement } from '../host/contract';
import type { Screens } from './screens';

export type Links = {
  /** Opens a web page outside the UI. */
  openUrl: (url: string) => Promise<void>;
};

export type Languages = {
  /** The user's languages, most preferred first. */
  languages: () => readonly string[];
};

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
      class={`self-stretch ${critical() ? 'bg-danger-tint' : 'bg-warning-tint'}`}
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
 * The strip covers the window's top inset, so the screens under it do not
 * keep clear of it (`belowTop`).
 */
export function BelowAnnouncements(
  props: Links &
    Languages & {
      announcements: () => readonly HostAnnouncement[];
      Texts: Screens['AnnouncementTexts'];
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
      <View class="flex-1 self-stretch">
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
          <PaneLayout
            width={pane.width}
            fold={pane.fold}
            corner={!over()}
            belowTop={over()}
          >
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
              <props.Texts
                announcements={props.announcements}
                languages={props.languages}
                openUrl={props.openUrl}
              />
            </View>
          </View>
        </Scroll>
      </Sheet>
    </View>
  );
}
