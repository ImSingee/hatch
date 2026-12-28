/**
 * What a page opened at an address shows first. In a browser the UI loads the
 * files of these screens at once (`screens/lazy-screens.tsx`), and the page
 * asks for them before the UI runs (`clients/web/src/early-files.ts`).
 */
import type { AppPartPlace, LinkTarget, SettingsPage } from './links';
import { linkTarget } from './links';
import { screenPath } from './pages';

/** The screens' names in `lazyScreens`. */
export const FIRST_SCREENS = [
  'AboutHatch',
  'Account',
  'Agent',
  'AgentRunner',
  'AiProviders',
  'AppMarkdown',
  'AppPart',
  'Appearance',
  'Apps',
  'Backends',
  'Builder',
  'Chat',
  'DeliverySettings',
  'Desk',
  'Executions',
  'Me',
  'NewChat',
  'Notifications',
  'Tailscale',
  'Tasks',
  'Users',
] as const;

export type FirstScreen = (typeof FIRST_SCREENS)[number];

const SETTINGS: Record<SettingsPage, FirstScreen> = {
  about: 'AboutHatch',
  account: 'Account',
  'agent-runner': 'AgentRunner',
  appearance: 'Appearance',
  backends: 'Backends',
  builder: 'Builder',
  notifications: 'DeliverySettings',
  providers: 'AiProviders',
  tailscale: 'Tailscale',
  users: 'Users',
};

/** The parts of an App whose pages have Markdown. */
const READS: AppPartPlace['part'][] = ['api', 'docs'];

function screensOf(target: LinkTarget | null): FirstScreen[] {
  switch (target?.kind) {
    case 'agent':
      return ['Agent', target.chatId ? 'Chat' : 'NewChat'];
    case 'appDetails':
      if (!target.place) return ['Apps'];
      return READS.includes(target.place.part)
        ? ['Apps', 'AppPart', 'AppMarkdown']
        : ['Apps', 'AppPart'];
    case 'app':
    case 'apps':
      return ['Apps'];
    case 'appTasks':
      return ['Apps', 'Tasks'];
    case 'executions':
      return ['Apps', 'Executions'];
    case 'notifications':
      return ['Notifications'];
    case 'me':
      return target.page ? ['Me', SETTINGS[target.page]] : ['Me'];
    default:
      return ['Desk'];
  }
}

/** `address`: the page's whole address, `null` when it has none. */
export const firstScreens = (address: string | null): FirstScreen[] =>
  screensOf(
    address ? linkTarget(screenPath(address), new URL(address).origin) : null,
  );
