/** The bar over the desk, as the React UI has it: the sections, then the
 * search, the notifications, the date and the user's menu. */
import { Image, Text, View, cleanup, locale, computed, signal } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Each,
  Icon,
  IconBell,
  IconButton,
  IconDashboard,
  IconLogout,
  IconMenu2,
  IconSettings,
  If,
} from '@hatch/ui';
import { TriggerMenu, currentPane } from '@hatch/ui/surfaces';
import type { AccountState } from './account-state';
import type { Ctx } from './context';
import { FOLDED_TO } from './desk-mode';
import { UserTile } from './desk/kit';
import { createSignOut } from './sign-out';

export const MENU_BAR_HEIGHT = 40;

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
  /** Their page is open. */
  inNotifications: boolean;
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
  const folded = computed(() => pane.width() <= FOLDED_TO);
  const current = () => props.places.find((place) => place.current);
  const today = () =>
    new Intl.DateTimeFormat(locale(), {
      month: 'short',
      day: 'numeric',
      weekday: 'short',
    }).format(now());
  const { signOut } = props.ctx.host;
  const leaving = signOut ? createSignOut(signOut, null) : null;
  const name = () => account.user().name || account.user().email || '?';
  return (
    <View
      class="flex-row items-center justify-between gap-1.5 self-stretch border-b border-hairline bg-surface-panel px-3.5 backdrop-blur-md"
      style={{ height: MENU_BAR_HEIGHT }}
    >
      <View class="min-w-0 flex-row items-center gap-0.5">
        <If when={folded()}>
          <TriggerMenu
            onOpenChange={props.onMenu}
            trigger={
              <View
                class={`${ITEM} min-w-9`}
                accessibilityLabel={t('web.nav.openNavigation')}
              >
                <Icon icon={IconMenu2} size="lg" />
              </View>
            }
            items={props.places.map(({ label, open }) => ({
              label,
              onSelect: open,
            }))}
          />
        </If>
        <BaseButton
          class={`${ITEM} gap-1.5`}
          accessibilityLabel={t('web.nav.brandHome')}
          onPress={props.goHome}
        >
          <Image src={`${origin}/logo192.png`} class="size-5" />
          <Text class="text-body font-heading text-foreground">
            {t('app.name')}
          </Text>
        </BaseButton>
        <If when={!folded() || current()}>
          <View class="mx-1.5 h-4 w-px bg-hairline" />
        </If>
        <If
          when={!folded()}
          else={
            <Text class="truncate text-body font-label text-muted-foreground">
              {current()?.label ?? ''}
            </Text>
          }
        >
          <View
            class="flex-row gap-0.5"
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no nav element; the role is its landmark.
            role="navigation"
            accessibilityLabel={t('web.desktop.primary')}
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
        </If>
      </View>
      <View class="flex-row items-center gap-0.5">
        {props.children}
        <View>
          <IconButton
            icon={IconBell}
            size="sm"
            label={
              props.unread() > 0
                ? props.unread() === 1
                  ? t('web.nav.notificationsUnread.one', { count: 1 })
                  : t('web.nav.notificationsUnread.other', {
                      count: props.unread(),
                    })
                : t('web.nav.notifications')
            }
            selected={props.inNotifications}
            onPress={props.openNotifications}
          />
          <If when={props.unread() > 0}>
            <View
              style={{ pointerEvents: 'none' }}
              class="absolute right-1 top-1 size-2 rounded-full border border-card bg-primary"
            />
          </If>
        </View>
        <If when={!folded()}>
          <Text class="px-2 text-body font-strong text-muted-foreground">
            {today()}
          </Text>
        </If>
        <TriggerMenu
          end
          onOpenChange={props.onMenu}
          header={
            <View class="border-b border-hairline px-2.5 pb-2 pt-1">
              <Text class="truncate text-caption text-muted-foreground">
                {account.user().email || name()}
              </Text>
            </View>
          }
          trigger={
            <View class={ITEM} accessibilityLabel={t('web.nav.accountMenu')}>
              <UserTile
                name={name()}
                id={account.user().id}
                src={account.picture()}
                size={26}
              />
            </View>
          }
          items={[
            {
              label: t('web.nav.notifications'),
              icon: IconBell,
              onSelect: props.openNotifications,
            },
            {
              label: t('web.nav.dashboards'),
              icon: IconDashboard,
              onSelect: props.openDashboards,
            },
            {
              label: t('web.nav.settings'),
              icon: IconSettings,
              onSelect: props.openSettings,
            },
            ...(leaving
              ? [
                  'separator' as const,
                  {
                    label: t('web.common.signOut'),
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
