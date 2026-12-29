import { AppShell, IconLeaf, Page, Text, mount } from '@hatch/ui';

const NAMES = ['Desk', 'Agent', 'Apps', 'Notifications', 'Me'];

mount(() => (
  <AppShell
    title="Garden"
    sections={NAMES.map((name) => ({
      id: name,
      label: name,
      icon: IconLeaf,
      content: () => (
        <Page title={`About ${name}`}>
          <Text>{name}</Text>
        </Page>
      ),
    }))}
    actions={<Text>Search everything here</Text>}
  />
));
