/** A long message of the user's, folded, among short ones. */
import {
  Button,
  ChatMessage,
  ChatThread,
  Page,
  mount,
  signal,
} from '@hatch/ui';

const LINES = Array.from({ length: 30 }, (_, index) => `Line ${index}`);
const MESSAGES = [
  { id: 'short', text: 'Water the beds.' },
  { id: 'long', text: LINES.join('\n') },
  { id: 'last', text: 'And the pots.' },
];
const LATER = Array.from({ length: 30 }, (_, index) => ({
  id: `later-${index}`,
  text: `Later ${index}`,
}));

function App() {
  const open = signal<readonly string[]>([]);
  const later = signal(false);
  return (
    <Page
      title="Thread"
      scroll={false}
      actions={<Button label="Go on" onPress={() => later.set(true)} />}
    >
      <ChatThread
        label="Messages"
        items={later() ? [...MESSAGES, ...LATER] : MESSAGES}
        getKey={(message) => message.id}
        renderItem={(message) => (
          <ChatMessage
            // oxlint-disable-next-line jsx-a11y/aria-role -- `ChatMessage` takes who wrote the message, not an ARIA role.
            role="user"
            text={message().text}
            fold={{
              open: open().includes(message().id),
              onToggle: () =>
                open.set(
                  open().includes(message().id)
                    ? open().filter((id) => id !== message().id)
                    : [...open(), message().id],
                ),
              labels: { open: 'Show all', close: 'Show less' },
            }}
          />
        )}
      />
    </Page>
  );
}

mount(App);
