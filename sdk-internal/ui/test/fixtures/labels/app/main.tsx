import {
  Button,
  DatePicker,
  Form,
  List,
  ListDetailPage,
  Select,
  TextField,
  mount,
  setLabels,
  signal,
} from '@hatch/ui';

const CROPS = [{ value: 'beans', label: 'Beans' }];
const FRENCH = {
  search: 'Chercher',
  clear: 'Effacer',
  choose: 'Choisir',
  pickDate: 'Choisir une date',
  fieldTime: 'Heure de {field}',
  empty: 'Rien ici.',
  required: 'Remplissez ce champ.',
};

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
        <>
          <Select label="Crop" options={CROPS} value="beans" clearable />
          <Select label="Bed" options={CROPS} />
          <DatePicker label="Sown" withTime />
          <List items={[] as string[]} renderItem={() => <></>} />
          <Form id="plum-note" onSubmit={() => undefined}>
            <TextField name="note" label="Note" required />
            <Button type="submit" label="Save" />
          </Form>
        </>
      )}
      empty={{ title: 'No fruit' }}
      search={{ value: '', onChange: () => undefined }}
    />
  );
}

mount(App);
