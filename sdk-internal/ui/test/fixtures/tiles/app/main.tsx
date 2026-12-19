import {
  Each,
  Button,
  Card,
  IconTile,
  IconTileGrid,
  PageDots,
  Page,
  Stack,
  Text,
  TextField,
  Tile,
  TileGrid,
  mount,
  signal,
} from '@hatch/ui';

function App() {
  const columns = signal(12);
  const bed = signal('Herbs');
  const page = signal(0);
  const pages = signal(3);
  const pressed = signal('none');
  return (
    <Page title="Beds">
      <Stack>
        <Button label="Four columns" onPress={() => columns.set(4)} />
        <Button label="One page" onPress={() => pages.set(1)} />
        <Button label="Rename" onPress={() => bed.set('Kitchen herbs')} />
        <Button
          label="Many pages"
          onPress={() => {
            pages.set(20);
            page.set(19);
          }}
        />
        <TileGrid columns={columns()}>
          <Tile x={0} y={0} w={2} h={1}>
            <Card title="North" onPress={() => undefined} />
          </Tile>
          <Tile x={2} y={0} w={1} h={2}>
            <Card title="South" onPress={() => undefined} />
          </Tile>
          <Tile x={10} y={2} w={6} h={1}>
            <Card title="West" onPress={() => undefined} />
          </Tile>
        </TileGrid>
        <PageDots
          count={pages()}
          index={page()}
          onSelect={(index) => page.set(index)}
        />
        <Text>{`On page ${page() + 1}`}</Text>
        <IconTileGrid>
          <Each
            of={[
              'Seed swap',
              'Harvest log',
              'Compost',
              'Rain gauge',
              'Orchard',
            ]}
          >
            {(name) => (
              <IconTile
                label={name()}
                icon={{ name: name(), colorKey: name() }}
                onPress={() => pressed.set(`open:${name()}`)}
                menu={[
                  {
                    label: `Details of ${name()}`,
                    onSelect: () => pressed.set(`details:${name()}`),
                  },
                ]}
              />
            )}
          </Each>
        </IconTileGrid>
        <Text>{`pressed:${pressed()}`}</Text>
        <Card title={bed()}>
          <TextField label="Note" />
        </Card>
      </Stack>
    </Page>
  );
}

mount(App);
