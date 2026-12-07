/** A paged `List` that starts empty and loads its first page through
 * `onEndReached`. */
import { List, ListItem, Page, mount } from '@hatch/ui';
import { createBeds } from './beds';

function App() {
  const beds = createBeds();
  return (
    <Page title="Beds">
      <List
        items={beds.items()}
        getKey={(item) => item}
        onEndReached={beds.more}
        loadingMore={beds.loading()}
        renderItem={(item) => <ListItem title={item()} />}
      />
    </Page>
  );
}

mount(App);
