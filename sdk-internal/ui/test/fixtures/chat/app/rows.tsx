/**
 * A paged list of rows with swipe actions and a context menu, in a page
 * that scrolls; what the rows do is written to a log line. Buttons disable
 * the rows, replace their first action, and add or remove one while they
 * show.
 */
import { Button, List, ListItem, Page, Text, mount, signal } from '@hatch/ui';

const PAGE = 6;

function App() {
  const log = signal<string[]>([]);
  const add = (line: string) => log.set([...log(), line]);
  const count = signal(PAGE);
  const loading = signal(false);
  const calls = signal(0);
  const locked = signal(false);
  const archived = signal(false);
  const pinnable = signal(false);
  const deletable = signal(true);
  const items = () =>
    Array.from({ length: count() }, (_, index) => `Row ${index}`);
  return (
    <Page title="Rows">
      <Text>{`log:${log().join('|')}`}</Text>
      <Text>{`loaded:${count()} calls:${calls()}`}</Text>
      <Button label="Lock rows" onPress={() => locked.set(true)} />
      <Button label="Archive all" onPress={() => archived.set(true)} />
      <Button label="Allow pins" onPress={() => pinnable.set(true)} />
      <Button label="Forbid deletes" onPress={() => deletable.set(false)} />
      <List
        items={items()}
        getKey={(item) => item}
        loadingMore={loading()}
        onEndReached={() => {
          calls.set(calls() + 1);
          if (count() >= 60) return;
          loading.set(true);
          setTimeout(() => {
            count.set(count() + PAGE);
            loading.set(false);
          }, 20);
        }}
        renderItem={(item) => (
          <ListItem
            title={item()}
            description="A row"
            status={
              item() === 'Row 0'
                ? { tone: 'accent', label: 'Running' }
                : undefined
            }
            onPress={() => add(`open:${item()}`)}
            disabled={locked()}
            swipeActions={[
              archived()
                ? { label: 'Restore', onPress: () => add(`restore:${item()}`) }
                : { label: 'Archive', onPress: () => add(`archive:${item()}`) },
              ...(deletable()
                ? [
                    {
                      label: 'Delete',
                      destructive: true,
                      onPress: () => add(`delete:${item()}`),
                    },
                  ]
                : []),
              ...(pinnable()
                ? [{ label: 'Pin', onPress: () => add(`pin:${item()}`) }]
                : []),
            ]}
          />
        )}
      />
    </Page>
  );
}

mount(App);
