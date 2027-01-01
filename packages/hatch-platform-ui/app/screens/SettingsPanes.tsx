/** The settings in a window on a desk: their pages in a list beside the one
 * that shows, as the React UI has them. */
import { Scroll, Text, View } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import { Avatar, Each, Icon, IconUser, If } from '@hatch/ui';
import { PaneLayout, currentPane } from '@hatch/ui/surfaces';
import type { SettingsPage } from '../core/links';
import type { AccountState } from './account-state';
import { DeskModeContext } from './desk-mode';
import { SETTINGS } from './Search';

const WIDTH = 232;

const GROUPS: {
  title: () => string;
  /** `null`: the overview, where all of them start. */
  pages: (SettingsPage | null)[];
}[] = [
  {
    title: () => t('me.preferences'),
    pages: [null, 'account', 'appearance', 'notifications'],
  },
  {
    title: () => t('me.space'),
    pages: ['providers', 'users', 'tailscale'],
  },
  {
    title: () => t('me.status'),
    pages: ['backends', 'builder', 'agent-runner', 'about'],
  },
];

export function SettingsPanes(props: {
  account: AccountState;
  /** The page that shows; `null`: the overview. */
  page: () => SettingsPage | null;
  show: (page: SettingsPage | null) => void;
  children?: JSX.Element;
}) {
  const windows = DeskModeContext();
  const pane = currentPane();
  const { user, picture } = props.account;
  const name = () => user().name || t('me.unnamed');
  return (
    <View class="flex-1 flex-row self-stretch">
      <If when={windows()}>
        <Scroll
          class="grow-0 self-stretch border-r border-hairline bg-muted"
          style={{ width: WIDTH }}
          contentClass="gap-1 p-3"
        >
          <View class="flex-row items-center gap-2.5 px-2 pb-2 pt-1">
            <Avatar
              name={user().name || user().email || '?'}
              src={picture() ?? undefined}
              colorKey={user().id}
              size="lg"
              shape="tile"
              decorative
            />
            <View class="min-w-0 flex-1">
              <Text class="truncate text-body font-heading text-foreground">
                {name()}
              </Text>
              <Text class="truncate text-caption text-muted-foreground">
                {user().email ?? ''}
              </Text>
            </View>
          </View>
          <Each of={GROUPS}>
            {(group) => (
              <View
                class="gap-0.5"
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no nav element; the role is its landmark.
                role="navigation"
                accessibilityLabel={group().title()}
              >
                <Text class="px-2 pb-1 pt-3 text-caption font-label text-muted-foreground">
                  {group().title()}
                </Text>
                <Each of={group().pages}>
                  {(page) => {
                    const key = page();
                    const shown = () => props.page() === key;
                    return (
                      <BaseButton
                        selected={shown()}
                        class="min-h-9 flex-row items-center gap-2.5 self-stretch rounded-(--radius-md) px-2 hover:bg-surface-hover selected:bg-card selected:shadow-card focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                        onPress={() => props.show(key)}
                      >
                        <Icon
                          icon={key === null ? IconUser : SETTINGS[key].icon}
                          size="lg"
                          tone={shown() ? 'accent' : 'muted'}
                        />
                        <Text class="min-w-0 flex-1 truncate text-body font-label text-foreground">
                          {key === null
                            ? t('windows.overview')
                            : SETTINGS[key].title()}
                        </Text>
                      </BaseButton>
                    );
                  }}
                </Each>
              </View>
            )}
          </Each>
        </Scroll>
      </If>
      <View class="min-w-0 flex-1 self-stretch">
        <PaneLayout
          width={() => pane.width() - (windows() ? WIDTH : 0)}
          fold={() => (windows() ? null : pane.fold())}
          corner
        >
          {props.children}
        </PaneLayout>
      </View>
    </View>
  );
}
