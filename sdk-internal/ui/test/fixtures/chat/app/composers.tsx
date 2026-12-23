/**
 * Composers whose options change while their list is open, and ones that
 * leave out what others pass; what they send is written to the log line.
 */
import {
  Button,
  ChatMessage,
  Composer,
  Page,
  Stack,
  Text,
  mount,
  signal,
} from '@hatch/ui';
import type { MentionOption } from '@hatch/ui';

const APPS = [
  { id: 'a1', name: 'Seed Shelf', detail: '/seeds' },
  { id: 'a2', name: 'Watering', detail: '/water' },
  { id: 'a3', name: 'Bed Planner', detail: '/beds' },
];

function App() {
  const log = signal('');
  const refreshed = signal<readonly MentionOption[]>(APPS);
  const thinned = signal<readonly MentionOption[]>(APPS);
  const reads = signal(0);
  /** A message whose text and mention change in place. */
  const planned = signal({ name: 'Seed Shelf', when: 'now' });
  /** The options are read again as the list opens, as an App does. */
  const read = (apps: typeof refreshed, next: readonly MentionOption[]) => {
    setTimeout(() => {
      apps.set(next);
      reads.set(reads() + 1);
    }, 300);
  };
  // An App's own handler, from before mentions, with a parameter of its own.
  const send = (text: string, urgent = false) =>
    log.set(`${text}|${JSON.stringify(urgent)}`);
  return (
    <Page title="Composers" scroll={false}>
      <Stack gap="md">
        <Text>{`log:${log()}`}</Text>
        <Text>{`reads:${reads()}`}</Text>
        <Composer
          label="Refreshed message"
          mentions={{
            options: refreshed(),
            onOpen: () =>
              read(
                refreshed,
                APPS.map((app) => ({ ...app, src: 'data:,' })),
              ),
            needsText: true,
          }}
          onSend={(text) => log.set(text)}
          labels={{ send: 'Send refreshed' }}
        />
        <Composer
          label="Thinned message"
          mentions={{
            options: thinned(),
            onOpen: () =>
              read(
                thinned,
                APPS.filter((app) => app.id !== 'a2'),
              ),
          }}
          onSend={(text) => log.set(text)}
        />
        <Composer label="Own handler" onSend={send} />
        <Composer
          label="Without tools"
          tools={undefined}
          onSend={send}
          labels={{ send: 'Send without tools' }}
        />
        <Button
          label="Change message"
          onPress={() => planned.set({ name: 'Watering', when: 'later' })}
        />
        <ChatMessage
          // oxlint-disable-next-line jsx-a11y/aria-role -- `ChatMessage` takes who wrote the message, not an ARIA role.
          role="user"
          text={`Use @${planned().name} ${planned().when}`}
          mentions={[{ id: 'a', name: planned().name, start: 4 }]}
        />
      </Stack>
    </Page>
  );
}

mount(App);
