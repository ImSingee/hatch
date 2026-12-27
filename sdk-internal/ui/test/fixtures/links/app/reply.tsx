/** A reply with a link, and nothing else that asks for links. */
import { ChatMessage, Page, mount } from '@hatch/ui';

function App() {
  return (
    <Page title="Reply">
      <ChatMessage
        // oxlint-disable-next-line jsx-a11y/aria-role -- `ChatMessage` takes who wrote the message, not an ARIA role.
        role="agent"
        text="[Tickets](https://tickets.example/)"
      />
    </Page>
  );
}

mount(App);
