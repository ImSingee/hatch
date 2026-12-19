import {
  Button,
  ListDetailPage,
  Select,
  Stack,
  Text,
  TextField,
  mount,
  signal,
} from '@hatch/ui';

type Bed = { id: number; watered: boolean };

const CROPS = [{ value: 'beans', label: 'Beans' }];
const COVERS = [{ value: 'straw', label: 'Straw' }];

function App() {
  const search = signal('');
  const beds = signal<Bed[]>([0, 1, 2].map((id) => ({ id, watered: false })));
  const water = (id: number) =>
    beds.set(
      beds().map((bed) => (bed.id === id ? { ...bed, watered: true } : bed)),
    );
  return (
    <ListDetailPage
      title="Beds"
      items={beds().filter((bed) => `Bed ${bed.id}`.includes(search()))}
      getKey={(bed) => String(bed.id)}
      renderItem={(bed) => ({
        title: `Bed ${bed.id}`,
        badge: bed.watered ? { label: 'Watered', tone: 'success' } : undefined,
        // Bed 2 takes notes once it is watered.
        control:
          bed.id === 2 && !bed.watered ? undefined : (
            <TextField label={`Note for bed ${bed.id}`} labelHidden />
          ),
      })}
      detailTitle={(bed) => `Bed ${bed.id}`}
      renderDetail={(bed) => (
        <Stack>
          <Text>Soil of bed {String(bed().id)}</Text>
          <Button
            label={`Water bed ${bed().id}`}
            onPress={() => water(bed().id)}
          />
          <Select label="Crop" options={CROPS} value="beans" clearable />
          <Select label="Cover" options={COVERS} value="straw" clearable />
        </Stack>
      )}
      search={{ value: search(), onChange: (value) => search.set(value) }}
    />
  );
}

mount(App);
