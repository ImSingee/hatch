import { Button, ListDetailPage, Stack, Text, mount, signal } from '@hatch/ui';

const beds = signal(['North', 'South']);
const selected = signal<string | null>(null);
const open = signal(false);
const looking = signal(false);
const made = signal(0);

mount(() => (
  <ListDetailPage
    title="Beds"
    actions={<Button label="New bed" onPress={() => open.set(true)} />}
    items={beds()}
    getKey={(bed) => bed}
    renderItem={(bed) => ({ title: bed })}
    selectedKey={selected()}
    onSelect={(bed) => selected.set(bed)}
    detailTitle={(bed) => `Bed ${bed}`}
    detailLoading={looking()}
    start={{
      title: 'New bed',
      open: open(),
      onClose: () => open.set(false),
      render: () => {
        made.set(made() + 1);
        return (
          <Stack>
            <Text>Where is it?</Text>
            <Text>{`Made ${made()}`}</Text>
            <Button
              label="Read again"
              onPress={() => beds.set([...beds(), 'West'])}
            />
            <Button label="Look" onPress={() => looking.set(true)} />
          </Stack>
        );
      },
    }}
    renderDetail={(bed) => <Text>{`About ${bed()}`}</Text>}
  />
));
