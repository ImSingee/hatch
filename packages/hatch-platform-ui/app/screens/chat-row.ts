/** What a chat is called and how it stands, where chats are listed. */
import { t } from 'nsh/i18n';
import type { ListItemProps } from '@hatch/ui';
import type { SessionSummary } from '../core/types';

/** What the instance calls a chat it has not named yet. */
const UNNAMED = 'New chat';

export const chatTitle = (title: string): string =>
  title && title !== UNNAMED ? title : t('agent.untitled');

export const chatName = (chat: SessionSummary): string => chatTitle(chat.title);

export function chatStatus(chat: SessionSummary): ListItemProps['status'] {
  switch (chat.activity) {
    case 'working':
      return { tone: 'accent', label: t('agent.working') };
    case 'needs_input':
      return { tone: 'warning', label: t('agent.needsInput') };
    case 'failed':
      return { tone: 'danger', label: t('agent.failed') };
    default:
      return undefined;
  }
}
