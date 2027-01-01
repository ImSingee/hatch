/** The bar over the desk, as the React UI has it: the sections, then the
 * search, the notifications, the date and the user's menu. */
import { Image, Text, View, cleanup, locale, signal } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Each,
  IconBell,
  IconButton,
  IconDashboard,
  IconLogout,
  IconSettings,
  If,
} from '@hatch/ui';
import { TriggerMenu, currentPane } from '@hatch/ui/surfaces';
import type { AccountState } from './account-state';
import type { Ctx } from './context';
import { createSignOut } from './sign-out';

export const MENU_BAR_HEIGHT = 40;

/** Narrower, the bar has no room for the date. */
const DATE_FROM = 900;

const ITEM =
  'h-7.5 flex-row items-center justify-center rounded-(--radius-sm) px-2.5 hover:bg-surface-hover aria-expanded:bg-surface-hover pointer-coarse:h-9 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring';

export type MenuBarPlace = {
  id: string;
  label: string;
  current: boolean;
  open: () => void;
};

const time = () => new Date();

export function MenuBar(props: {
  ctx: Ctx;
  account: AccountState;
  places: readonly MenuBarPlace[];
  /** Whether nothing but the Desk shows, where the brand leads. */
  goHome: () => void;
  /** The search, and what is wrong. */
  children?: JSX.Element;
  unread: () => number;
  openNotifications: () => void;
  openDashboards: () => void;
  openSettings: () => void;
  onMenu: (open: boolean) => void;
}) {
  const { account } = props;
  const { origin } = props.ctx.instance;
  const pane = currentPane();
  account.read();
  const now = signal(time());
  const clock = setInterval(() => now.set(time()), 60_000);
  cleanup(() => clearInterval(clock));
  const today = () =>
    new Intl.DateTimeFormat(locale(), {
      month: 'short',
      day: 'numeric',
      weekday: 'short',
    }).format(now());
  const { signOut } = props.ctx.host;
  const leaving = signOut
    ? createSignOut(signOut, () =>
        t('me.signOutPageDescription', {
          address: origin.replace(/^https?:\/\//, ''),
        }),
      )
    : null;
  const name = () => account.user().name || account.user().email || '?';
  return (
    <View
      class="flex-row items-center justify-between gap-1.5 self-stretch border-b border-hairline bg-surface-panel px-3.5 backdrop-blur-md"
      style={{ height: MENU_BAR_HEIGHT }}
    >
      <View class="min-w-0 flex-row items-center gap-0.5">
        <BaseButton
          class={`${ITEM} gap-1.5`}
          accessibilityLabel={t('windows.home')}
          onPress={props.goHome}
        >
          <Image src={`${origin}/logo192.png`} class="size-5" />
          <Text class="text-body font-heading text-foreground">
            {t('app.name')}
          </Text>
        </BaseButton>
        <View class="mx-1.5 h-4 w-px bg-hairline" />
        <View
          class="flex-row gap-0.5"
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no nav element; the role is its landmark.
          role="navigation"
          accessibilityLabel={t('common.sections')}
        >
          <Each of={props.places} key={(place) => place.id}>
            {(place) => (
              <BaseButton
                selected={place().current}
                class={`${ITEM} selected:bg-surface-hover`}
                onPress={() => place().open()}
              >
                <Text class="text-body font-strong text-foreground">
                  {place().label}
                </Text>
              </BaseButton>
            )}
          </Each>
        </View>
      </View>
      <View class="flex-row items-center gap-0.5">
        {props.children}
        <View>
          <IconButton
            icon={IconBell}
            size="sm"
            label={
              props.unread() > 0
                ? t('windows.unread', { count: props.unread() })
                : t('notifications.title')
            }
            onPress={props.openNotifications}
          />
          <If when={props.unread() > 0}>
            <View
              style={{ pointerEvents: 'none' }}
              class="absolute right-1 top-1 size-2 rounded-full border border-card bg-primary"
            />
          </If>
        </View>
        <If when={pane.width() >= DATE_FROM}>
          <Text class="px-2 text-body font-strong text-muted-foreground">
            {today()}
          </Text>
        </If>
        <TriggerMenu
          onOpenChange={props.onMenu}
          header={
            <View class="border-b border-hairline px-2.5 pb-2 pt-1">
              <Text class="truncate text-caption text-muted-foreground">
                {account.user().email || name()}
              </Text>
            </View>
          }
          trigger={
            <View
              class={ITEM}
              accessibilityLabel={t('windows.account', { name: name() })}
            >
              <Avatar
                name={name()}
                src={account.picture() ?? undefined}
                colorKey={account.user().id}
                size="sm"
                shape="tile"
                decorative
              />
            </View>
          }
          items={[
            {
              label: t('notifications.title'),
              icon: IconBell,
              onSelect: props.openNotifications,
            },
            {
              label: t('dashboards.title'),
              icon: IconDashboard,
              onSelect: props.openDashboards,
            },
            {
              label: t('windows.settings'),
              icon: IconSettings,
              onSelect: props.openSettings,
            },
            ...(leaving
              ? [
                  'separator' as const,
                  {
                    label: t('me.signOut'),
                    icon: IconLogout,
                    disabled: leaving.busy(),
                    onSelect: () => void leaving.ask(),
                  },
                ]
              : []),
          ]}
        />
      </View>
    </View>
  );
}
