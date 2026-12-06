import { useWidgetRefresh } from '@hatch/app/widget';
import { Page, Text, mount } from '@hatch/ui';

/** Shared with a widget: outside one, its refresh handler is inert. */
function Garden() {
  useWidgetRefresh(() => {});
  return <Text>The whole App</Text>;
}

function App() {
  return (
    <Page title="Garden">
      <Garden />
    </Page>
  );
}

mount(App);
