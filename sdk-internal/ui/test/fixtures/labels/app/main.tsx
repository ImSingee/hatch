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
  submitFailed: 'Envoi impossible.',
};
// Only the word, as an App written before `fieldTime` gives it.
const GERMAN = { time: 'Uhrzeit' };

function App() {
  // The App's language: the labels follow it as it changes.
  const language = signal<'en' | 'fr' | 'de'>('en');
  setLabels(() =>
    language() === 'fr' ? FRENCH : language() === 'de' ? GERMAN : {},
  );
  return (
    <ListDetailPage
      title="Fruits"
      actions={
        <>
          <Button label="Français" onPress={() => language.set('fr')} />
          <Button label="Deutsch" onPress={() => language.set('de')} />
        </>
      }
      items={['Plum']}
      getKey={(fruit) => fruit}
      renderItem={(fruit) => ({ title: fruit })}
      detailTitle={(fruit) => fruit}
      renderDetail={() => (
        <>
          <Select label="Crop" options={CROPS} value="beans" clearable />
          <Select label="Bed" options={CROPS} />
          {/* A `$` in a label is shown as written. */}
          <DatePicker label="Sown ($&)" withTime />
          <List items={[] as string[]} renderItem={() => <></>} />
          {/* Fails without a message of its own. */}
          <Form id="plum-note" onSubmit={() => Promise.reject(new Error(''))}>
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
