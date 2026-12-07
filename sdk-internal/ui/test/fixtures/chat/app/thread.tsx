/**
 * A thread that says which messages are on screen and scrolls to one on
 * request: the newest is on screen when it opens, the oldest after the
 * App asks for it.
 */
import {
  Button,
  ChatMessage,
  ChatThread,
  Page,
  Text,
  mount,
  signal,
} from '@hatch/ui';

const MESSAGES = Array.from({ length: 40 }, (_, index) => ({
  id: `m${index}`,
  text: `Message ${index}`,
}));

function App() {
  const shown = signal<readonly string[]>([]);
  const target = signal<{ key: string } | null>(null);
  return (
    <Page title="Thread" scroll={false}>
      <Text>{`viewable:${shown().join(',')}`}</Text>
      <Button
        label="Go to the first"
        onPress={() => target.set({ key: 'm0' })}
      />
      <ChatThread
        label="Messages"
        items={MESSAGES}
        getKey={(message) => message.id}
        onViewable={(keys) => shown.set(keys)}
        scrollTo={target()}
        renderItem={(message) => (
          <ChatMessage
            // oxlint-disable-next-line jsx-a11y/aria-role -- `ChatMessage` takes who wrote the message, not an ARIA role.
            role="agent"
            text={message().text}
          />
        )}
      />
    </Page>
  );
}

mount(App);
