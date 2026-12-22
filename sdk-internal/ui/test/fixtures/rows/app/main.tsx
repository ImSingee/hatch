/** Rows whose title and value compete for the line, and one to compare each
 * with. `Larger text` doubles the text, as a user's setting does. */
import { Button, List, ListItem, mount, Page, Switch } from '@hatch/ui';
import { setFontScale } from 'nsh';

const LONG = 'Beds along the northern fence that need the most water';
/** One word, as a package's version is, wider than a phone. */
const VERSION = '0.1.0+hostapi.9.0123456789abcdef0123456789abcdef01234567';

const go = () => {};

mount(() => (
  <Page title="Rows">
    <List>
      <ListItem title="Beds" value="3 plants" onPress={go} />
      <ListItem title={LONG} value="6 plants" onPress={go} />
      <ListItem title="Interface version" value={`${VERSION}a`} />
      <ListItem title={`${LONG} now`} value={`${VERSION}b`} onPress={go} />
      <ListItem
        title="Newest version"
        value={`${VERSION}c`}
        control={<Switch label="Ask first" labelHidden />}
      />
    </List>
    <Button label="Larger text" onPress={() => setFontScale(2)} />
  </Page>
));
