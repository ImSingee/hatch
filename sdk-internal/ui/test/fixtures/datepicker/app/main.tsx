import { DatePicker, Page, Stack, mount } from '@hatch/ui';

function App() {
  return (
    <Page title="Planting">
      <Stack>
        <DatePicker label="Sow on" value="2026-04-12" />
      </Stack>
    </Page>
  );
}

mount(App);
