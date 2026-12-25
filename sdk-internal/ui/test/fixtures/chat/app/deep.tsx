/**
 * A reply, a question and a card whose Markdown nests lists past what is
 * read, beside a reply with a list of four levels.
 */
import { AskCard, ChatMessage, Page, Stack, mount } from '@hatch/ui';
import { Card, Markdown } from '@hatch/ui/card';

const deep = (levels: number, word: string) => `${'- '.repeat(levels)}${word}`;

function App() {
  return (
    <Page title="Deep">
      <Stack gap="md">
        <ChatMessage
          // oxlint-disable-next-line jsx-a11y/aria-role -- `ChatMessage` takes who wrote the message, not an ARIA role.
          role="agent"
          text={deep(150, 'reply')}
        />
        <ChatMessage
          // oxlint-disable-next-line jsx-a11y/aria-role -- `ChatMessage` takes who wrote the message, not an ARIA role.
          role="agent"
          text={deep(4, 'read')}
        />
        <AskCard
          questions={[
            { id: 'q', prompt: deep(150, 'question'), options: ['Yes'] },
          ]}
          onSubmit={() => {}}
        />
        <Card>
          <Markdown>{deep(150, 'card')}</Markdown>
        </Card>
      </Stack>
    </Page>
  );
}

mount(<App />);
