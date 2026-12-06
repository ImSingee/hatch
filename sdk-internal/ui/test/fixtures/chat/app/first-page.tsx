/** A `ListDetailPage` that starts empty, with an empty state, and loads
 * its first page through `onEndReached`. */
import { ListDetailPage, Text, mount } from '@hatch/ui';
import { createBeds } from './beds';

function App() {
  const beds = createBeds();
  return (
    <ListDetailPage
      title="Beds"
      items={beds.items()}
      getKey={(item) => item}
      onEndReached={beds.more}
      loadingMore={beds.loading()}
      renderItem={(item) => ({ title: item })}
      empty={{ title: 'No beds' }}
      detailTitle={(item) => item}
      renderDetail={(item) => <Text>{item()}</Text>}
    />
  );
}

mount(App);
