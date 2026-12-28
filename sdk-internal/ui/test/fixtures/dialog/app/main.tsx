import {
  Button,
  Dialog,
  Form,
  Page,
  Row,
  Sheet,
  Stack,
  Switch,
  Text,
  TextField,
  mount,
  signal,
} from '@hatch/ui';

const shown = signal<'dialog' | 'sheet' | 'form' | 'tall' | null>(null);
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
      <Button label="Open form" onPress={() => shown.set('form')} />
      <Button label="Open tall" onPress={() => shown.set('tall')} />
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
    <Dialog open={shown() === 'form'} onOpenChange={close} title="A long form">
      <Form
        id="long"
        onSubmit={() => {
          throw new Error('The instance said no');
        }}
      >
        {Array.from({ length: 14 }, (_, index) => (
          <TextField key={index} name={`f${index}`} label={`Field ${index}`} />
        ))}
        <Button label="Send" kind="primary" type="submit" />
      </Form>
    </Dialog>
    <Sheet open={shown() === 'tall'} onOpenChange={close} title="A side task">
      <Stack grow justify="between">
        <Text>At the top</Text>
        <Text>At the end</Text>
      </Stack>
    </Sheet>
  </Page>
));
