import { Button, ListDetailPage, mount, signal } from '@hatch/ui';

const beds = signal(['North', 'South']);

/** A list whose items are lists. */
mount(() => (
  <ListDetailPage
    title="Beds"
    items={beds()}
    getKey={(bed) => bed}
    renderItem={(bed) => ({ title: bed })}
    detailTitle={(bed) => bed}
    detailScroll={false}
    renderDetail={(bed) => (
      <ListDetailPage
        title={`Plants of ${bed()}`}
        items={['Basil', 'Thyme']}
        getKey={(plant) => plant}
        renderItem={(plant) => ({ title: plant })}
        detailTitle={(plant) => plant}
        renderDetail={() => (
          <Button label="Refresh beds" onPress={() => beds.set([...beds()])} />
        )}
      />
    )}
  />
));
