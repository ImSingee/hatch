import {
  AlertDialog,
  Button,
  Dialog,
  Page,
  Sheet,
  Stack,
  TextField,
  Toast,
  mount,
  signal,
} from '@hatch/ui';

const say = (title: string, onPress: () => void) =>
  Toast.show({ title, action: { label: `${title}: again`, onPress } });

/** Forms that stay open while they say what happened. */
function App() {
  const note = signal(false);
  const color = signal(false);
  const said = signal('Nothing');
  const saves = signal(0);
  return (
    <Page title={said()}>
      <Stack>
        <Button
          label="Open"
          onPress={() => {
            say('Copied', () => said.set('Copied twice'));
            note.set(true);
          }}
        />
        <Button
          label="Delete"
          onPress={async () => {
            const sure = await AlertDialog.confirm({
              title: 'Delete the note?',
              confirmLabel: 'Delete it',
            });
            if (sure) say('Deleted', () => said.set('Back again'));
          }}
        />
      </Stack>
      <Dialog
        title="Edit note"
        description={`Saved ${saves()} times`}
        open={note()}
        onOpenChange={note.set}
        actions={
          <>
            <Button
              label="Done"
              onPress={() => {
                note.set(false);
                say('Saved', () => said.set('Saved twice'));
              }}
            />
            <Button label="Save" onPress={() => saves.set(saves() + 1)} />
          </>
        }
      >
        <Stack>
          <TextField label="Text" value="" onChange={() => {}} />
          <Button
            label="Check"
            onPress={() => say('Not saved', () => said.set('Tried again'))}
          />
          <Button label="More" onPress={() => color.set(true)} />
        </Stack>
      </Dialog>
      <Sheet title="Pick a color" open={color()} onOpenChange={color.set}>
        <Button
          label="Pick"
          onPress={() => say('Not picked', () => said.set('Picked again'))}
        />
      </Sheet>
    </Page>
  );
}

mount(App);
