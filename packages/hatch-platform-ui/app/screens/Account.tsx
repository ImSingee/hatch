/**
 * Settings, Account: the user's picture and name, the page Hatch opens on, how
 * long an App left in the background keeps running, and how they sign in. The
 * web's page of the same address, but for how messages reach a working Agent,
 * which Me shows itself.
 */
import { t } from 'nsh/i18n';
import { Page, Stack } from '@hatch/ui';
import { ApiKeys } from './account-keys';
import { BackgroundApps, Homepage } from './account-opening';
import { Profile } from './account-profile';
import { Passkeys, Password, Sessions } from './account-sign-in';
import type { AccountState } from './account-state';
import type { Ctx } from './context';
import { createRead, onReturn } from './read';

export function Account(props: { ctx: Ctx; account: AccountState }) {
  const { ctx } = props;
  const sessions = createRead(ctx, (stop) => ctx.instance.loginSessions(stop));
  onReturn(ctx, props.account.read);
  return (
    <Page
      title={t('account.title')}
      description={t('account.description')}
      width="narrow"
    >
      <Stack gap="xl" align="stretch">
        <Profile ctx={ctx} account={props.account} />
        <Homepage ctx={ctx} />
        <BackgroundApps ctx={ctx} />
        {/* A new password signs the others out. */}
        <Password ctx={ctx} onChanged={() => void sessions.follow()} />
        <Passkeys ctx={ctx} />
        <ApiKeys ctx={ctx} />
        <Sessions ctx={ctx} read={sessions} />
      </Stack>
    </Page>
  );
}
