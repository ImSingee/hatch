/** A page that does not scroll, with its title hidden: its content starts
 * at the top. */
import { Page, Text, mount } from '@hatch/ui';

function App() {
  return (
    <Page title="Bare" scroll={false} hideTitle>
      <Text>Top line</Text>
    </Page>
  );
}

mount(App);
