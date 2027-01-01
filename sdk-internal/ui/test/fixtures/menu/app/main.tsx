import { List, ListItem, Menu, Page, Row, mount } from '@hatch/ui';

const items = [
  { label: 'Rename bed', onSelect: () => {} },
  { label: 'Move bed', onSelect: () => {} },
];

function App() {
  return (
    <Page title="Beds">
      <Row>
        <Menu trigger="button" label="Actions" items={items} />
        <Menu
          trigger="button"
          quiet
          label="Bloom"
          detail="Medium"
          items={items}
        />
      </Row>
      <List>
        <ListItem title="North bed" menu={items} />
      </List>
    </Page>
  );
}

mount(App);
