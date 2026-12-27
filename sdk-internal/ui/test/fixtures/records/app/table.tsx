import { DataTable, Stack, Text, mount, signal } from '@hatch/ui';

const opened = signal('nothing');

mount(() => (
  <Stack>
    <Text>Opened {opened()}</Text>
    <DataTable
      label="Beds"
      columns={[{ key: 'name', title: 'Name' }]}
      rows={[{ name: 'North' }, { name: 'South' }]}
      onRowPress={(bed) => opened.set(bed.name)}
    />
  </Stack>
));
