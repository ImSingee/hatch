/**
 * Going somewhere by its name, with ⌘K or the button by the sections: the
 * places of the instance and its Apps.
 */
import {
  Button,
  Icon,
  IconActivity,
  IconApps,
  IconBell,
  IconBolt,
  IconCloud,
  IconDashboard,
  IconHammer,
  IconInfoCircle,
  IconLayoutGrid,
  IconMessages,
  IconPalette,
  IconRobot,
  IconSearch,
  IconSettings,
  IconSparkles,
  IconUser,
  IconUsers,
  IconButton,
  If,
} from '@hatch/ui';
import {
  SearchPalette,
  SectionsContext,
  currentPane,
  overlayShown,
} from '@hatch/ui/surfaces';
import type { SearchGroup } from '@hatch/ui/surfaces';
import {
  cleanup,
  computed,
  context,
  keymap,
  locale,
  platform,
  signal,
  Text,
  untracked,
} from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import { shownApps } from '../core/apps';
import type { AppSummary } from '../core/apps';
import { SETTINGS_PAGES } from '../core/links';
import type { SettingsPage } from '../core/links';
import { browser } from '../host/browser';
import { SEARCH_CHORD } from '../host/contract';
import type { Ctx } from './context';
import { DeskModeContext, FOLDED_TO } from './desk-mode';

export type SearchControl = {
  open: () => boolean;
  /** Shows it, or closes it again. Over a dialog nothing happens. */
  toggle: () => void;
  close: () => void;
};

/** Whether it shows, with its shortcut. Call it where the screens are made. */
export function createSearch(ctx: Ctx): SearchControl {
  const open = signal(false);
  const toggle = () => {
    if (untracked(open)) open.set(false);
    else if (!overlayShown()) {
      void ctx.mentionApps.load();
      open.set(true);
    }
  };
  cleanup(keymap.bind(SEARCH_CHORD, toggle, { when: 'always' }));
  return { open, toggle, close: () => open.set(false) };
}

/** By the sections, where they are beside or above the page. In a narrow
 * window the sections need the room of its label. */
export function SearchButton(props: { search: SearchControl }) {
  const pane = currentPane();
  const windows = DeskModeContext();
  return (
    <>
      {windows() ? (
        <BaseButton
          class="h-7.5 flex-row items-center gap-1.5 rounded-(--radius-sm) px-2.5 hover:bg-surface-hover pointer-coarse:h-9 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          accessibilityLabel={t('web.palette.search')}
          onPress={props.search.toggle}
        >
          <Icon icon={IconSearch} tone="muted" />
          <If when={pane.width() > FOLDED_TO}>
            <Text class="rounded-(--radius-xs) border border-hairline px-1.25 text-eyebrow text-neutral-strong">
              {keymap.label(SEARCH_CHORD)}
            </Text>
          </If>
        </BaseButton>
      ) : pane.width() < 640 ? (
        <IconButton
          icon={IconSearch}
          label={t('search.label')}
          onPress={props.search.toggle}
        />
      ) : (
        <Button
          kind="subtle"
          size="sm"
          icon={IconSearch}
          label={
            !platform.desktop
              ? t('common.search')
              : t('search.button', { shortcut: keymap.label(SEARCH_CHORD) })
          }
          onPress={props.search.toggle}
        />
      )}
    </>
  );
}

/** The search around the sections, for `TitleSearch`. */
export const SearchContext = context<SearchControl | null>(null);

/** The button in the title row of each section's page, or nothing: only a
 * phone's browser has no other way to the search while the sections are at the
 * bottom, which has no room for it. The phone apps have none, as before. Call
 * it where the page is made. */
export function titleSearch(): () => JSX.Element | undefined {
  const search = SearchContext();
  const sections = SectionsContext();
  return () =>
    browser && search && sections() === null ? (
      <IconButton
        icon={IconSearch}
        label={t('search.label')}
        onPress={search.toggle}
      />
    ) : undefined;
}

/** The pages of the settings, as the lists of them name them. */
export const SETTINGS: Record<
  SettingsPage,
  {
    title: () => string;
    /** What it is called where its group does not say that it is settings. */
    name?: () => string;
    icon: typeof IconBolt;
  }
> = {
  about: { title: () => t('about.title'), icon: IconInfoCircle },
  account: { title: () => t('account.title'), icon: IconUser },
  'agent-runner': { title: () => t('runner.title'), icon: IconRobot },
  appearance: { title: () => t('appearance.title'), icon: IconPalette },
  backends: { title: () => t('backends.title'), icon: IconBolt },
  builder: { title: () => t('builder.title'), icon: IconHammer },
  notifications: {
    title: () => t('me.notifications'),
    name: () => t('notifications.settings.title'),
    icon: IconBell,
  },
  providers: { title: () => t('providers.title'), icon: IconSparkles },
  tailscale: { title: () => t('tailscale.title'), icon: IconCloud },
  users: { title: () => t('users.title'), icon: IconUsers },
};

export function Search(props: {
  ctx: Ctx;
  search: SearchControl;
  /** Shows a page of the instance. */
  goTo: (path: string) => void;
  openApp: (app: AppSummary) => void;
}) {
  const { mentionApps } = props.ctx;
  const apps = computed(() =>
    shownApps(mentionApps.apps() ?? [], { locale: locale() }),
  );
  const windows = DeskModeContext();
  // The id of a place is its path on the instance.
  const places = (): SearchGroup => ({
    label: t('web.palette.goTo'),
    options: [
      { id: '/dashboard', label: t('desk.title'), icon: IconLayoutGrid },
      { id: '/agent', label: t('agent.title'), icon: IconMessages },
      {
        id: '/apps',
        label: windows() ? t('web.nav.allApps') : t('apps.title'),
        icon: IconApps,
      },
      { id: '/executions', label: t('executions.title'), icon: IconActivity },
      { id: '/dashboards', label: t('dashboards.title'), icon: IconDashboard },
      {
        id: '/notifications',
        label: t('notifications.title'),
        icon: IconBell,
      },
      {
        id: '/settings',
        ...(windows()
          ? { label: t('web.nav.settings'), icon: IconSettings }
          : {
              label: t('me.title'),
              detail: t('search.meDetail'),
              icon: IconUser,
            }),
      },
    ],
  });
  const groups = computed((): SearchGroup[] => [
    places(),
    {
      label: t('search.apps'),
      options: apps().map((app) => ({
        id: app.id,
        label: app.name,
        detail: app.description,
        keywords: [app.slug],
        src: (app.iconPath && mentionApps.icons()[app.iconPath]) || null,
      })),
    },
    // On a desk the settings have a search of their own.
    ...(windows()
      ? []
      : [
          {
            label: t('search.settings'),
            options: SETTINGS_PAGES.map((page) => ({
              id: `/settings/${page}`,
              label: SETTINGS[page].title(),
              keywords: [SETTINGS[page].name?.() ?? ''],
              icon: SETTINGS[page].icon,
            })),
          },
        ]),
  ]);
  const note = () => {
    switch (mentionApps.state()) {
      case 'loading':
        return t('chat.mention.loading');
      case 'failed':
        return t('chat.mention.failed');
      default:
        return undefined;
    }
  };
  return (
    <SearchPalette
      open={props.search.open()}
      onOpenChange={props.search.close}
      label={windows() ? t('web.palette.search') : t('search.label')}
      groups={groups()}
      note={note()}
      empty={windows() ? t('web.palette.nothingFound') : t('search.empty')}
      onPick={({ id }) => {
        const app = untracked(apps).find((one) => one.id === id);
        if (app) props.openApp(app);
        else props.goTo(id);
      }}
    />
  );
}
