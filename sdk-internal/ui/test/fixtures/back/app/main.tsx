import {
  Button,
  ListDetailPage,
  NavStack,
  Page,
  Text,
  createNavStack,
  mount,
} from '@hatch/ui';

const nav = createNavStack<'beds' | 'help'>(['beds']);

/** A detail with pages of its own. */
function Bed() {
  const inner = createNavStack<'soil' | 'log'>(['soil']);
  return (
    <NavStack stack={inner}>
      {(route) =>
        route === 'soil' ? (
          <Page title="Soil">
            <Button label="Open log" onPress={() => inner.push('log')} />
            <Button label="Open help" onPress={() => nav.push('help')} />
          </Page>
        ) : (
          <Page title="Log">
            <Text>Log of the bed</Text>
          </Page>
        )
      }
    </NavStack>
  );
}

mount(() => (
  <NavStack stack={nav}>
    {(route) =>
      route === 'beds' ? (
        <ListDetailPage
          title="Beds"
          items={['North', 'South']}
          getKey={(bed) => bed}
          renderItem={(bed) => ({ title: bed })}
          detailTitle={(bed) => `Bed ${bed}`}
          detailScroll={false}
          renderDetail={() => <Bed />}
        />
      ) : (
        <Page title="Help">
          <Text>How to water</Text>
        </Page>
      )
    }
  </NavStack>
));
