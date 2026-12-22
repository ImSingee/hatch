import {
  Button,
  Each,
  Heading,
  Page,
  Stack,
  Tabs,
  Text,
  mount,
} from '@hatch/ui';
import { NOTE } from './note';

const LINES = Array.from({ length: 40 }, (_, line) => `Line ${line + 1}`);

/** More than a page that does not scroll has room for. */
mount(() => (
  <Page title="Beds" scroll={false}>
    <Stack grow>
      <Heading level={3} lines={1}>
        Greenhouse
      </Heading>
      <Text lines={3}>{NOTE}</Text>
      <Tabs
        items={[
          { id: 'day', label: 'Day' },
          { id: 'week', label: 'Week' },
        ]}
      />
      <Button label="Water now" />
      <Each of={LINES}>{(line) => <Text lines={1}>{line()}</Text>}</Each>
    </Stack>
  </Page>
));
