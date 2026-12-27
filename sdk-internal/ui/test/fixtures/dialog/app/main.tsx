import {
  Button,
  Dialog,
  Page,
  Row,
  Sheet,
  Switch,
  Text,
  mount,
  signal,
} from '@hatch/ui';

const shown = signal<'dialog' | 'sheet' | null>(null);
const locked = signal(false);
const close = (open: boolean) => {
  if (!open) shown.set(null);
};

/** What both hold: the App's own button closes them, locked or not. */
function Content() {
  return (
    <>
      <Text>hatch_the-key</Text>
      <Button
        label="I have it"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- under test
        autoFocus
        onPress={() => shown.set(null)}
      />
    </>
  );
}

mount(() => (
  <Page title="Keys">
    <Switch label="Locked" value={locked()} onChange={(on) => locked.set(on)} />
    <Row>
      <Button label="Open dialog" onPress={() => shown.set('dialog')} />
      <Button label="Open sheet" onPress={() => shown.set('sheet')} />
    </Row>
    <Dialog
      open={shown() === 'dialog'}
      onOpenChange={close}
      locked={locked()}
      title="Your key"
    >
      <Content />
    </Dialog>
    <Sheet
      open={shown() === 'sheet'}
      onOpenChange={close}
      locked={locked()}
      title="Your key"
    >
      <Content />
    </Sheet>
  </Page>
));
