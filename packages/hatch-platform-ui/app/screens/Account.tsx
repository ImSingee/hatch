/**
 * Settings, Account: the user's picture and name, the page Hatch opens on, how
 * long an App left in the background keeps running, and how they sign in. The
 * web's page of the same address; in a narrow window Me shows how messages
 * reach a working Agent itself.
 */
import { t } from 'nsh/i18n';
import { Stack } from '@hatch/ui';
import { ApiKeys } from './account-keys';
import { AgentMessages, BackgroundApps, Homepage } from './account-opening';
import { Profile } from './account-profile';
import { Passkeys, Password, Sessions } from './account-sign-in';
import type { AccountState } from './account-state';
import type { Ctx } from './context';
import { Column, Columns } from './desk/kit';
import { SettingsPageFrame } from './desk/settings';
import { OnDesk } from './OnDesk';
import { createRead, onReturn } from './read';

export function Account(props: { ctx: Ctx; account: AccountState }) {
  const { ctx } = props;
  const sessions = createRead(ctx, (stop) => ctx.instance.loginSessions(stop));
  onReturn(ctx, props.account.read);
  const profile = () => <Profile ctx={ctx} account={props.account} />;
  const homepage = () => <Homepage ctx={ctx} />;
  const background = () => <BackgroundApps ctx={ctx} />;
  // A new password signs the others out.
  const password = () => (
    <Password ctx={ctx} onChanged={() => void sessions.follow()} />
  );
  const passkeys = () => <Passkeys ctx={ctx} />;
  const keys = () => <ApiKeys ctx={ctx} />;
  const signedIn = () => <Sessions ctx={ctx} read={sessions} />;
  return (
    <SettingsPageFrame
      title={t('account.title')}
      description={t('account.description')}
    >
      <OnDesk
        desk={() => (
          <Columns>
            <Column basis={380}>
              {profile()}
              {homepage()}
              <AgentMessages ctx={ctx} />
              {background()}
              {password()}
            </Column>
            <Column basis={380}>
              {passkeys()}
              {keys()}
              {signedIn()}
            </Column>
          </Columns>
        )}
        else={() => (
          <Stack gap="xl" align="stretch">
            {profile()}
            {homepage()}
            {background()}
            {password()}
            {passkeys()}
            {keys()}
            {signedIn()}
          </Stack>
        )}
      />
    </SettingsPageFrame>
  );
}
