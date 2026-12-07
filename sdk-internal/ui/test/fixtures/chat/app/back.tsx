/**
 * Pages pushed on iOS: "Note" after "Settings", whose back label has room,
 * and a long title after a long one, where the label must stop before the
 * title.
 */
import { Button, NavStack, Page, Text, createNavStack, mount } from '@hatch/ui';

type Route = 'settings' | 'note' | 'long';

const stack = createNavStack<Route>(['settings']);

const TITLES: Record<Route, string> = {
  settings: 'Settings',
  note: 'Note',
  long: 'Write the allotment newsletter',
};

function App() {
  return (
    <NavStack stack={stack}>
      {(route) => (
        <Page title={TITLES[route]}>
          <Text>{`Body of ${route}`}</Text>
          <Button label="Open note" onPress={() => stack.push('note')} />
          <Button label="Open long" onPress={() => stack.push('long')} />
        </Page>
      )}
    </NavStack>
  );
}

mount(App);
