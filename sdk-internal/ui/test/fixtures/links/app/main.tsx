/** Links without a handler of the App's: in a card and in a reply. */
import { ChatMessage, Page, mount } from '@hatch/ui';
import * as Card from '@hatch/ui/card';

function App() {
  return (
    <Page title="Links">
      <Card.Card>
        <Card.Text>
          See <Card.Link href="https://maps.example/a b">the map</Card.Link>
        </Card.Text>
        <Card.Button href="file:///etc/hosts">A file</Card.Button>
        <Card.Button href="tel:+4930123456">Call them</Card.Button>
      </Card.Card>
      <ChatMessage
        // oxlint-disable-next-line jsx-a11y/aria-role -- `ChatMessage` takes who wrote the message, not an ARIA role.
        role="agent"
        text="[Tickets](https://tickets.example/) are out."
      />
    </Page>
  );
}

mount(App);
