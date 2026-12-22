import {
  AppShell,
  IconNotes,
  IconPlus,
  ListDetailPage,
  Text,
  mount,
} from '@hatch/ui';

const list = (name: string) => (
  <ListDetailPage
    title={`All ${name}`}
    items={[`First ${name}`, `Second ${name}`]}
    getKey={(item) => item}
    renderItem={(item) => ({ title: item })}
    detailTitle={(item) => item}
    renderDetail={(item) => <Text>{`About ${item()}`}</Text>}
  />
);

mount(() => (
  <AppShell
    title="Garden"
    sections={[
      {
        id: 'beds',
        label: 'Beds',
        icon: IconPlus,
        content: () => list('beds'),
      },
      {
        id: 'tools',
        label: 'Tools',
        icon: IconNotes,
        content: () => list('tools'),
      },
    ]}
  />
));
