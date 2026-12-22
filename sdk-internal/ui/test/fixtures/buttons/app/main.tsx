import { Button, Row, Stack, mount } from '@hatch/ui';
import { IconPlus } from '@hatch/ui';

const LONG =
  'Download the soil report of every bed in the garden and send it to all the members';

function App() {
  return (
    <Stack>
      <Button label={LONG} />
      <Button label={`Add: ${LONG}`} icon={IconPlus} iconEnd={IconPlus} />
      <Button label={`Full: ${LONG}`} fullWidth />
      <Row>
        <Button label="Save" />
        <Button label="Add bed" icon={IconPlus} />
      </Row>
    </Stack>
  );
}

mount(App);
