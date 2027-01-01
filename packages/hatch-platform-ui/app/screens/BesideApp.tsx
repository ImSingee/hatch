import { View, computed, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { DeskModeContext } from './desk-mode';
import { WindowBar } from './DeskWindow';
import type { WindowIcon } from './DeskWindow';
import type { JSX } from 'nsh';
import {
  If,
  Each,
  Heading,
  IconButton,
  IconEyeOff,
  IconX,
  Row,
} from '@hatch/ui';
import { sessionOf } from '../core/app-sessions';
import type { AppSummary } from '../core/apps';
import { Detail } from './Apps';
import type { AppActions } from './app-actions';
import type { AppThemes } from './app-themes-state';

/** The App beside the sections: its name, Hide (it keeps running) and
 * Close, over what Apps shows of it (`Detail`). */
export function BesideApp(props: {
  app: () => AppSummary | null;
  actions: AppActions;
  themes: AppThemes;
  hide: () => void;
  /** Its picture and its tools, in the title bar of a window on a desk. */
  icon: (app: AppSummary) => WindowIcon;
  tools: (app: AppSummary) => JSX.Element;
}) {
  const windows = DeskModeContext();
  const { actions } = props;
  const { sessions } = actions.state;
  const key = computed(() => props.app()?.id ?? null);
  return (
    <Each of={key() === null ? [] : [key() as string]}>
      {() =>
        untracked(() => {
          const app = () => props.app() as AppSummary;
          const name = () => props.app()?.name ?? '';
          /** Ends the App where it runs (`actions.close` takes it from
           * beside); one that has ended only leaves. */
          const close = () => {
            const current = untracked(app);
            const now = sessionOf(untracked(sessions), current.id);
            if (now?.kind === 'running' || now?.kind === 'opening')
              void actions.close(current);
            else props.hide();
          };
          // The panes are inside the window's left and right safe area
          // (`Root`); the top one is the column's to keep clear of.
          return (
            <View class="flex-1 self-stretch pt-[env(safe-area-inset-top)]">
              <If
                when={windows()}
                else={
                  <Row gap="xs" align="center">
                    <View class="min-w-0 flex-1 pl-3">
                      <Heading level={4} lines={1}>
                        {name()}
                      </Heading>
                    </View>
                    <IconButton
                      icon={IconEyeOff}
                      label={t('apps.hideBeside', { name: name() })}
                      onPress={props.hide}
                    />
                    <IconButton
                      icon={IconX}
                      label={t('apps.closeBeside', { name: name() })}
                      onPress={close}
                    />
                  </Row>
                }
              >
                <WindowBar
                  title={name()}
                  icon={props.icon(app())}
                  tools={untracked(() => props.tools(app()))}
                  onMinimise={props.hide}
                  minimiseLabel={t('apps.hideBeside', { name: name() })}
                  onClose={close}
                  closeLabel={t('apps.closeBeside', { name: name() })}
                />
              </If>
              <Detail
                app={app}
                actions={actions}
                bare
                beside
                theme={() => props.themes.of(app().id)}
              />
            </View>
          );
        })
      }
    </Each>
  );
}
