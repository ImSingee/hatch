/** Apps to start with: a new chat offers them, and a Desk without Apps. */
import { t } from 'nsh/i18n';
import {
  IconBookmark,
  IconChartBar,
  IconListCheck,
  IconReceipt,
} from '@hatch/ui';

export const IDEAS = [
  { icon: IconListCheck, text: () => t('newChat.ideas.habits') },
  { icon: IconBookmark, text: () => t('newChat.ideas.bookmarks') },
  { icon: IconChartBar, text: () => t('newChat.ideas.workouts') },
  { icon: IconReceipt, text: () => t('newChat.ideas.expenses') },
];
