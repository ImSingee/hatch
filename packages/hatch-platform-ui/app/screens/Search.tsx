/**
 * Going somewhere by its name, with ⌘K or the button by the sections: the
 * places of the instance and its Apps.
 */
import {
  Button,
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
  IconSparkles,
  IconUser,
  IconUsers,
  IconButton,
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
  untracked,
} from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import { shownApps } from '../core/apps';
import type { AppSummary } from '../core/apps';
import { SETTINGS_PAGES } from '../core/links';
import type { SettingsPage } from '../core/links';
import { browser } from '../host/browser';
import { SEARCH_CHORD } from '../host/contract';
import type { Ctx } from './context';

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
  return (
    <>
      {pane.width() < 640 ? (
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
  // The id of a place is its path on the instance.
  const places = (): SearchGroup => ({
    label: t('search.goTo'),
    options: [
      { id: '/dashboard', label: t('desk.title'), icon: IconLayoutGrid },
      { id: '/agent', label: t('agent.title'), icon: IconMessages },
      { id: '/apps', label: t('apps.title'), icon: IconApps },
      { id: '/executions', label: t('executions.title'), icon: IconActivity },
      { id: '/dashboards', label: t('dashboards.title'), icon: IconDashboard },
      {
        id: '/notifications',
        label: t('notifications.title'),
        icon: IconBell,
      },
      {
        id: '/settings',
        label: t('me.title'),
        detail: t('search.meDetail'),
        icon: IconUser,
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
    {
      label: t('search.settings'),
      options: SETTINGS_PAGES.map((page) => ({
        id: `/settings/${page}`,
        label: SETTINGS[page].title(),
        keywords: [SETTINGS[page].name?.() ?? ''],
        icon: SETTINGS[page].icon,
      })),
    },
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
      label={t('search.label')}
      groups={groups()}
      note={note()}
      empty={t('search.empty')}
      onPick={({ id }) => {
        const app = untracked(apps).find((one) => one.id === id);
        if (app) props.openApp(app);
        else props.goTo(id);
      }}
    />
  );
}
