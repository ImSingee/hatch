/** The command that reads the same as the page, for the user's own Agent. */
import { t } from 'nsh/i18n';
import { IconCopy, IconTerminal, List, ListItem } from '@hatch/ui';
import { copier } from './copy';
import type { Ctx } from './ctx';

export function AppCommand(props: { ctx: Ctx; command: string }) {
  const copy = copier(props.ctx.host);
  return (
    <List>
      <ListItem
        icon={IconTerminal}
        title={t('appDocs.command')}
        description={props.command}
        wrap
        actions={
          copy
            ? [
                {
                  label: t('appDocs.copyCommand'),
                  icon: IconCopy,
                  onPress: () => copy(props.command),
                },
              ]
            : []
        }
      />
    </List>
  );
}
