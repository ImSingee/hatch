/**
 * A conversation page that does not scroll, in an App shell: the thread
 * fills the pane and the composer sits at its bottom.
 */
import {
  AppShell,
  ChatMessage,
  ChatThread,
  Composer,
  IconMessages,
  IconSettings,
  Page,
  Text,
  mount,
} from '@hatch/ui';

const MESSAGES = Array.from({ length: 40 }, (_, index) => ({
  id: `m${index}`,
  text: `Message ${index}`,
}));

function Conversation() {
  return (
    <Page title="Conversation" scroll={false}>
      <ChatThread
        label="Messages"
        items={MESSAGES}
        getKey={(message) => message.id}
        renderItem={(message) => (
          <ChatMessage
            role={Number(message().id.slice(1)) % 2 === 0 ? 'user' : 'agent'}
            text={message().text}
          />
        )}
      />
      <Composer label="Message" onSend={() => undefined} />
    </Page>
  );
}

function App() {
  return (
    <AppShell
      title="Chat"
      sections={[
        {
          id: 'chat',
          label: 'Chat',
          icon: IconMessages,
          badge: '2',
          content: Conversation,
        },
        {
          id: 'settings',
          label: 'Settings',
          icon: IconSettings,
          content: () => <Text>Settings</Text>,
        },
      ]}
    />
  );
}

mount(App);
