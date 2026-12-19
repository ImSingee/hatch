import {
  Button,
  ListDetailPage,
  Select,
  mount,
  setLabels,
  signal,
} from '@hatch/ui';

const CROPS = [{ value: 'beans', label: 'Beans' }];
const FRENCH = { search: 'Chercher', clear: 'Effacer' };

function App() {
  // The App's language: the labels follow it as it changes.
  const french = signal(false);
  setLabels(() => (french() ? FRENCH : {}));
  return (
    <ListDetailPage
      title="Fruits"
      actions={<Button label="Français" onPress={() => french.set(true)} />}
      items={['Plum']}
      getKey={(fruit) => fruit}
      renderItem={(fruit) => ({ title: fruit })}
      detailTitle={(fruit) => fruit}
      renderDetail={() => (
        <Select label="Crop" options={CROPS} value="beans" clearable />
      )}
      empty={{ title: 'No fruit' }}
      search={{ value: '', onChange: () => undefined }}
    />
  );
}

mount(App);
