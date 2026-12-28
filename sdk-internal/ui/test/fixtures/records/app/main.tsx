import {
  Button,
  ListDetailPage,
  Stack,
  Text,
  TextField,
  mount,
  signal,
} from '@hatch/ui';

type Bed = { id: string; name: string; soil: string };

const BEDS: Bed[] = [
  { id: 'north', name: 'North bed', soil: 'dry' },
  { id: 'south', name: 'South bed', soil: 'dry' },
];

function App() {
  const beds = signal(BEDS);
  const query = signal('');
  return (
    <ListDetailPage
      title="Beds"
      items={beds()}
      getKey={(bed) => bed.id}
      group={(bed) => `Group ${bed.soil}`}
      search={{
        value: query(),
        onChange: query.set,
        matches: (bed) => bed.name.includes(query()),
      }}
      renderItem={(bed) => ({
        title: bed.name,
        control: <TextField label={`Count in ${bed.name}`} labelHidden />,
      })}
      detailTitle={(bed) => bed.name}
      renderDetail={(bed) => (
        <Stack>
          <Text>Soil is {bed().soil}</Text>
          <TextField label="Notes" />
        </Stack>
      )}
      actions={
        <Stack direction="row">
          <Button
            label="Water all"
            onPress={() =>
              beds.set(beds().map((bed) => ({ ...bed, soil: 'wet' })))
            }
          />
          <Button
            label="Water the first"
            onPress={() =>
              beds.set(
                beds().map((bed, index) =>
                  index === 0 ? { ...bed, soil: 'wet' } : bed,
                ),
              )
            }
          />
        </Stack>
      }
    />
  );
}

mount(App);
