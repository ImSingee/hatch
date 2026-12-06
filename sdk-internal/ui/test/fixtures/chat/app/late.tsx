/** A paged list whose App adds each short page before it clears
 * `loadingMore`: the list keeps loading until the rows run out. */
import { List, ListItem, Page, Text, mount, signal } from '@hatch/ui';

function App() {
  const count = signal(2);
  const loading = signal(false);
  const items = () =>
    Array.from({ length: count() }, (_, index) => `Pot ${index}`);
  return (
    <Page title="Pots">
      <Text>{`loaded:${count()}`}</Text>
      <List
        items={items()}
        getKey={(item) => item}
        loadingMore={loading()}
        onEndReached={() => {
          if (count() >= 20) return;
          loading.set(true);
          count.set(count() + 2);
          setTimeout(() => loading.set(false), 50);
        }}
        renderItem={(item) => <ListItem title={item()} />}
      />
    </Page>
  );
}

mount(App);
