import {
  AppShell,
  Button,
  Composer,
  IconButton,
  List,
  ListItem,
  Menu,
  Page,
  Row,
  Text,
  mount,
  IconApps,
  IconBell,
  IconHome,
  IconMessage,
  IconUser,
} from '@hatch/ui';

const home = () => (
  <Page title="Beds">
    <Row>
      <Row grow>
        <Text lines={1}>Garden and greenhouse</Text>
        <Text>5:01 PM</Text>
      </Row>
      <IconButton icon={IconBell} label="Remind me" />
    </Row>
    <List>
      <ListItem
        title="Language"
        value="Same as this device"
        avatar={{ name: 'Garden', shape: 'tile' }}
        onPress={() => {}}
      />
    </List>
    <Button label="Sign out" />
    <Button label="Open in the browser and sign in again" fullWidth />
  </Page>
);
const agent = () => (
  <Page title="Agent">
    <Composer
      label="Message"
      placeholder="Ask"
      onSend={() => {}}
      tools={
        <Menu trigger="button" label="A model with a long name" items={[]} />
      }
    />
  </Page>
);
const empty = (title: string) => () => <Page title={title} />;

/** Five sections, as many as a phone's bar takes, one with a long name. */
mount(() => (
  <AppShell
    title="Garden"
    sections={[
      { id: 'home', label: 'Home', icon: IconHome, content: home },
      { id: 'apps', label: 'Apps', icon: IconApps, content: empty('Apps') },
      {
        id: 'chat',
        label: 'Agent',
        icon: IconMessage,
        content: agent,
      },
      {
        id: 'news',
        label: 'Notifications',
        icon: IconBell,
        content: empty('Notifications'),
      },
      { id: 'me', label: 'Me', icon: IconUser, content: empty('Me') },
    ]}
  />
));
