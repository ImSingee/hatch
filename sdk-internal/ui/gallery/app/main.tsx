/**
 * The `@hatch/ui` gallery: every component in every variant and state, with
 * invented sample content. It is the library's verification target and the
 * catalogue screenshot suite. `host.params.section` opens a section.
 */
import { host } from 'nsh';
import {
  AppShell,
  IconButton,
  IconChecklist,
  IconLayoutGrid,
  IconTypography,
  IconLayoutSidebar,
  IconMessage,
  IconMessages,
  IconPencil,
  IconPin,
  IconSettings,
  IconTable,
  Toast,
  mount,
} from '@hatch/ui';
import { Basics } from './sections/basics';
import { Cards } from './sections/cards';
import { Chat } from './sections/chat';
import { Data } from './sections/data';
import { Feedback } from './sections/feedback';
import { Inputs } from './sections/inputs';
import { Navigation } from './sections/navigation';
import { Patterns } from './sections/patterns';

const PINNED = ['Garden beds', 'Tool shed', 'Seed swaps'];

function Gallery() {
  const start = host.params.section;
  return (
    <AppShell
      title="UI gallery"
      defaultValue={typeof start === 'string' ? start : undefined}
      sections={[
        {
          id: 'basics',
          label: 'Basics',
          icon: IconTypography,
          content: Basics,
        },
        { id: 'inputs', label: 'Inputs', icon: IconPencil, content: Inputs },
        {
          id: 'data',
          label: 'Data',
          icon: IconTable,
          badge: '99+',
          content: Data,
        },
        { id: 'cards', label: 'Cards', icon: IconChecklist, content: Cards },
        {
          id: 'feedback',
          label: 'Feedback',
          icon: IconMessage,
          content: Feedback,
        },
        {
          id: 'navigation',
          label: 'Navigation',
          icon: IconLayoutSidebar,
          content: Navigation,
        },
        {
          id: 'chat',
          label: 'Chat',
          icon: IconMessages,
          badge: '3',
          content: Chat,
        },
        {
          id: 'patterns',
          label: 'Patterns',
          icon: IconLayoutGrid,
          content: Patterns,
        },
      ]}
      actions={<IconButton icon={IconSettings} label="Gallery settings" />}
      shortcuts={{
        title: 'Pinned',
        icon: IconPin,
        items: PINNED.map((name) => ({
          id: name,
          label: name,
          icon: { name },
          onPress: () => Toast.success(`Opens ${name}`),
          menu: [
            { label: 'Open', onSelect: () => Toast.success(`Opens ${name}`) },
          ],
        })),
      }}
    />
  );
}

mount(Gallery);
