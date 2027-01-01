import {
  AskCard,
  Button,
  ChatMessage,
  Page,
  Stack,
  mount,
  signal,
} from '@hatch/ui';

/** Texts an Agent can write that NSH's Markdown reader fails on, nests past
 * drawing, or reads as nothing. */
const TEXTS: Record<string, string> = {
  fails: '- > <!-- old\n1. Update now',
  comment: '<!-- only a note -->',
  definition: '[a]: https://example.com',
  deep: `${'>'.repeat(200)} deep`,
  fence: '```',
  picture:
    '<details><summary><img src="https://example.com/a.png"></summary></details>',
};

/** A reply is each text in turn, streaming until it is finished. */
function App() {
  const name = signal('fails');
  const streaming = signal(true);
  return (
    <Page title="Unreadable">
      <Stack gap="md">
        <ChatMessage
          // oxlint-disable-next-line jsx-a11y/aria-role -- `ChatMessage` takes who wrote the message, not an ARIA role.
          role="agent"
          text={TEXTS[name()]}
          streaming={streaming()}
        />
        {Object.keys(TEXTS).map((each) => (
          <Button
            key={each}
            label={`Show ${each}`}
            onPress={() => name.set(each)}
          />
        ))}
        <Button label="Finish" onPress={() => streaming.set(false)} />
        <AskCard
          questions={[
            {
              id: 'q',
              prompt: TEXTS.fails,
              options: [
                { id: 'a', label: 'Tulips' },
                { id: 'b', label: 'Roses' },
              ],
            },
          ]}
          onSubmit={() => {}}
        />
      </Stack>
    </Page>
  );
}

mount(App);
