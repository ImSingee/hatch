/**
 * An ask card whose draft the App keeps, so it survives the card being
 * made again, as a `ChatThread` does when a row scrolls far away.
 */
import { AskCard, Button, Page, Text, mount, signal } from '@hatch/ui';
import type { AskDraft } from '@hatch/ui';

function App() {
  const shown = signal(true);
  const draft = signal<AskDraft>({});
  return (
    <Page title="Ask">
      <Button label="Hide card" onPress={() => shown.set(false)} />
      <Button label="Show card" onPress={() => shown.set(true)} />
      {shown() ? (
        <AskCard
          questions={[
            {
              id: 'beds',
              prompt: 'Which beds?',
              options: [
                { id: 'north', label: 'North bed' },
                { id: 'south', label: 'South bed' },
              ],
              allowMultiple: true,
            },
          ]}
          draft={draft()}
          onDraftChange={(next) => draft.set(next)}
          onSubmit={() => {}}
        />
      ) : (
        <Text>hidden</Text>
      )}
    </Page>
  );
}

mount(App);
