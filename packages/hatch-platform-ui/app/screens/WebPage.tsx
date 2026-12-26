/**
 * A page of the instance's web in place of the sections: the back button is
 * the UI's and always leaves the page, everything under it is the web's.
 */
import { untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Each,
  EmptyState,
  IconAlertTriangle,
  IconLoader2,
  IconLogin,
  IconWorld,
  Page,
  Toast,
} from '@hatch/ui';
import type { HostApps } from '../host/api';
import { errorText, isCancelled } from './context';
import type { PagesState } from './pages-state';
import { AttachedSurface } from './surface';

export function WebPage(props: { apps: HostApps | null; state: PagesState }) {
  const { apps, state } = props;
  const inBrowser = {
    label: t('apps.openInBrowser'),
    onPress: () =>
      void state.inBrowser().catch((error) => {
        if (!isCancelled(error))
          Toast.error(t('webPage.browserFailed'), errorText(error));
      }),
  };
  const again = { label: t('webPage.openAgain'), onPress: state.retry };
  /** One key for each thing there is to show, so each is built once. */
  const view = () => {
    const page = state.page();
    if (page === null) return [];
    if (page.kind === 'shown') return [`shown:${page.sessionId}`];
    if (page.kind === 'failed') return [`failed:${page.code}`];
    if (page.kind === 'closed') return [`closed:${page.reason}`];
    return ['opening:'];
  };
  const build = (key: string) => {
    const kind = key.slice(0, key.indexOf(':'));
    const about = key.slice(key.indexOf(':') + 1);
    if (kind === 'shown')
      return apps?.attach ? (
        <AttachedSurface
          sessionId={about}
          Surface={apps.Surface}
          attach={apps.attach}
          onGone={state.gone}
          onFailed={state.attachFailed}
        />
      ) : undefined;
    if (kind === 'opening')
      return (
        <EmptyState
          icon={IconLoader2}
          tone="accent"
          title={t('webPage.opening')}
        />
      );
    if (kind === 'closed' && about === 'signed_out')
      return (
        <EmptyState
          icon={IconLogin}
          title={t('webPage.signedOutTitle')}
          description={t('webPage.signedOutDescription')}
          action={again}
        />
      );
    if (kind === 'closed')
      return (
        <EmptyState
          icon={IconWorld}
          title={
            about === 'crashed'
              ? t('webPage.crashedTitle')
              : about === 'evicted'
                ? t('webPage.evictedTitle')
                : t('webPage.closedTitle')
          }
          action={again}
          secondaryAction={inBrowser}
        />
      );
    return (
      <EmptyState
        icon={IconAlertTriangle}
        title={t('webPage.failedTitle')}
        description={
          about === 'not_found'
            ? t('webPage.notFound')
            : about === 'package_unavailable'
              ? t('webPage.unavailable')
              : about === 'page_refused'
                ? t('webPage.refused')
                : t('error.generic')
        }
        action={again}
        secondaryAction={inBrowser}
      />
    );
  };
  return (
    <Page title={t('webPage.title')} hideTitle scroll={false} width="full">
      <Each of={view()}>{(key) => untracked(() => build(key()))}</Each>
    </Page>
  );
}
