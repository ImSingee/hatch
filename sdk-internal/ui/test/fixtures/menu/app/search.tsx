/** A menu of many entries, with a search field and an entry of its own under
 * them. */
import { Menu, Page, Row, Text, mount, signal } from '@hatch/ui';

const BEDS = Array.from({ length: 30 }, (_, index) => `Bed ${index + 1}`);

function App() {
  const query = signal('');
  const chosen = signal('');
  /** Makes the entries anew, as the answers of a poll do. */
  const polled = signal(0);
  setInterval(() => polled.set(polled() + 1), 200);
  return (
    <Page title="Beds">
      <Row>
        <Menu
          trigger="button"
          label="Beds"
          search={{
            label: 'Search beds',
            value: query(),
            onChange: query.set,
          }}
          items={[
            ...(query()
              ? []
              : [
                  {
                    label: 'Sort',
                    items: ['By name', 'By age'].map((order) => ({
                      label: order,
                      onSelect: () => chosen.set(order),
                    })),
                  },
                ]),
            ...BEDS.filter((bed) => polled() >= 0 && bed.includes(query())).map(
              (bed) => ({
                label: bed,
                disabled: bed === 'Bed 1',
                onSelect: () => chosen.set(bed),
              }),
            ),
          ]}
          footer={[
            'separator',
            { label: 'Manage beds', onSelect: () => chosen.set('manage') },
          ]}
        />
      </Row>
      <Text>{`chose:${chosen()}`}</Text>
    </Page>
  );
}

mount(App);
