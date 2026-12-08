import {
  Button,
  Card,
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
        <Card title={bed()}>
          <TextField label="Note" />
        </Card>
      </Stack>
    </Page>
  );
}

mount(App);
