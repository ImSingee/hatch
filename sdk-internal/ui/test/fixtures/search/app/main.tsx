import { Button, IconBell, Page, Text, mount } from '@hatch/ui';
import { SearchPalette } from '@hatch/ui/surfaces';
import { signal } from 'nsh';

const places = [
  { id: 'beds', label: 'Garden beds', icon: IconBell },
  { id: 'log', label: 'Harvest log', icon: IconBell },
];
const tools = [
  { id: 'can', label: 'Watering can', detail: 'For the beds', src: null },
  { id: 'hoe', label: 'Hoe', keywords: ['weeding'], src: null },
];

function App() {
  const open = signal(false);
  const picked = signal('nothing');
  return (
    <Page title="Shed">
      <Button label="Find" onPress={() => open.set(true)} />
      <Text>{`Picked ${picked()}`}</Text>
      <SearchPalette
        open={open()}
        onOpenChange={(next) => open.set(next)}
        label="Find a thing"
        groups={[
          { label: 'Places', options: places },
          { label: 'Tools', options: tools },
        ]}
        empty="Nothing like it"
        onPick={(option) => picked.set(option.id)}
      />
    </Page>
  );
}

mount(App);
