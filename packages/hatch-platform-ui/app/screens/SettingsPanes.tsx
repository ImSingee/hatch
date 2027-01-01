/** The settings in a window on a desk: their pages in a list beside the one
 * that shows, as the React UI has them. */
import { Image, Text, View, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  IconBell,
  IconHammer,
  IconInfoCircle,
  IconLogout,
  IconPalette,
  IconRobot,
  IconSettings,
  IconUsers,
  If,
} from '@hatch/ui';
import {
  IconNetwork,
  IconServer2,
  IconServerBolt,
  IconUserCircle,
} from './desk/icons';
import type { SettingsPage } from '../core/links';
import type { AccountState } from './account-state';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';
import { WindowSplit } from './desk/kit';
import type { RailGroup, RailItem } from './desk/kit';
import { claimWindow } from './desk/windows';
import { createSignOut } from './sign-out';

type Entry = Omit<RailItem, 'key' | 'current' | 'open'> & {
  page: SettingsPage;
};

const groups = (): { label: string; items: Entry[] }[] => [
  {
    label: t('web.settings.group.personal'),
    items: [
      {
        page: 'account',
        label: t('web.settings.account.label'),
        icon: IconUserCircle,
        color: 'primary',
        keywords: t('web.settings.account.keywords'),
      },
      {
        page: 'appearance',
        label: t('web.settings.appearance.label'),
        icon: IconPalette,
        color: 'violet',
        keywords: t('web.settings.appearance.keywords'),
      },
    ],
  },
  {
    label: t('web.settings.group.space'),
    items: [
      {
        page: 'providers',
        label: t('web.settings.providers.label'),
        icon: IconServer2,
        color: 'orange',
        keywords: t('web.settings.providers.keywords'),
      },
      {
        page: 'users',
        label: t('web.settings.users.label'),
        icon: IconUsers,
        color: 'pink',
        keywords: t('web.settings.users.keywords'),
      },
      {
        page: 'notifications',
        label: t('web.settings.notifications.label'),
        icon: IconBell,
        color: 'amber',
        keywords: t('web.settings.notifications.keywords'),
      },
      {
        page: 'tailscale',
        label: t('web.settings.tailscale.label'),
        icon: IconNetwork,
        color: 'dark',
        keywords: t('web.settings.tailscale.keywords'),
      },
    ],
  },
  {
    label: t('web.settings.group.status'),
    items: [
      {
        page: 'backends',
        label: t('web.settings.backends.label'),
        icon: IconServerBolt,
        color: 'blue',
        keywords: t('web.settings.backends.keywords'),
      },
      {
        page: 'builder',
        label: t('web.settings.builder.label'),
        icon: IconHammer,
        color: 'teal',
        keywords: t('web.settings.builder.keywords'),
      },
      {
        page: 'agent-runner',
        label: t('web.settings.agentRunner.label'),
        icon: IconRobot,
        color: 'green',
        keywords: t('web.settings.agentRunner.keywords'),
      },
      {
        page: 'about',
        label: t('web.settings.about.label'),
        icon: IconInfoCircle,
        color: 'gray',
        keywords: t('web.settings.about.keywords'),
      },
    ],
  },
];

export function SettingsPanes(props: {
  ctx: Ctx;
  account: AccountState;
  /** The page that shows; `null`: the overview of a narrow window. */
  page: () => SettingsPage | null;
  show: (page: SettingsPage) => void;
  children?: JSX.Element;
}) {
  const windows = DeskModeContext();
  const { user, picture } = props.account;
  const name = () =>
    user().name || user().email || t('web.settings.accountFallback');
  const section = () =>
    groups()
      .flatMap((group) => group.items)
      .find((item) => item.page === props.page())?.label;
  claimWindow(() => ({
    title: section()
      ? t('web.settings.titleWithSection', { section: section() ?? '' })
      : t('web.settings.title'),
    icon: { kind: 'page', icon: IconSettings, color: 'gray' },
  }));
  const rail = (): RailGroup[] =>
    groups().map((group) => ({
      label: group.label,
      items: group.items.map(({ page, ...item }) => ({
        ...item,
        key: page,
        current: props.page() === page,
        open: () => props.show(page),
      })),
    }));
  const { signOut } = props.ctx.host;
  const leaving = signOut ? createSignOut(signOut, null) : null;
  return (
    <If when={windows()} else={<>{untracked(() => props.children)}</>}>
      <WindowSplit
        label={t('web.settings.sections')}
        searchLabel={t('web.settings.search')}
        identity={{
          tile: (
            <If
              when={picture()}
              else={
                <View class="size-12 items-center justify-center rounded-(--radius-md) bg-primary">
                  <Text class="text-section font-heading text-primary-foreground">
                    {Array.from(name().trim())[0]?.toUpperCase() ?? '?'}
                  </Text>
                </View>
              }
            >
              <Image
                src={picture() ?? ''}
                class="size-12 rounded-(--radius-md) object-cover"
              />
            </If>
          ),
          name: name(),
          meta: user().email ?? undefined,
        }}
        groups={rail()}
        footer={
          leaving ? (
            <Button
              label={t('web.common.signOut')}
              icon={IconLogout}
              fullWidth
              loading={leaving.busy()}
              onPress={() => void leaving.ask()}
            />
          ) : undefined
        }
      >
        {props.children}
      </WindowSplit>
    </If>
  );
}
