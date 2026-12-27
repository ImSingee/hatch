/**
 * Going somewhere by its name, with ⌘K or the button by the sections: the
 * places of the instance and its Apps.
 */
import {
  Button,
  IconActivity,
  IconApps,
  IconBell,
  IconDashboard,
  IconLayoutGrid,
  IconMessages,
  IconSearch,
  IconUser,
  IconButton,
} from '@hatch/ui';
import { SearchPalette, currentPane, overlayShown } from '@hatch/ui/surfaces';
import type { SearchGroup } from '@hatch/ui/surfaces';
import {
  cleanup,
  computed,
  keymap,
  locale,
  platform,
  signal,
  untracked,
} from 'nsh';
import { t } from 'nsh/i18n';
import { shownApps } from '../core/apps';
import type { AppSummary } from '../core/apps';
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

export function Search(props: {
  ctx: Ctx;
  search: SearchControl;
  /** Shows a page of the instance. */
  goTo: (path: string) => void;
  openApp: (app: AppSummary) => void;
}) {
  const { mentionApps } = props.ctx;
  const apps = computed(() =>
    shownApps(mentionApps.apps() ?? [], '', locale()),
  );
  // The id of a place is its path on the instance.
  const places = (): SearchGroup => ({
    label: t('search.goTo'),
    options: [
      { id: '/dashboard', label: t('desk.title'), icon: IconLayoutGrid },
      { id: '/agent', label: t('agent.title'), icon: IconMessages },
      { id: '/apps', label: t('apps.title'), icon: IconApps },
      { id: '/executions', label: t('search.executions'), icon: IconActivity },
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
