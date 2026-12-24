import { View } from 'nsh';
import {
  AppShell,
  Button,
  IconHash,
  IconList,
  If,
  Page,
  Text,
  mount,
  signal,
} from '@hatch/ui';
import { holdsHostedView } from '@hatch/ui/surfaces';

const open = signal(true);

/** Stands in for a view of the host's. */
function HostView() {
  holdsHostedView();
  return <Text>A view of the host</Text>;
}

/** A page that fills its pane, with its end marked. */
function Fill(props: { name: string; hosts?: boolean }) {
  return (
    <Page title={`${props.name} page`} scroll={false}>
      <View class="flex-1">
        {props.hosts ? (
          <>
            <Button label="Close the view" onPress={() => open.set(false)} />
            <If when={open()}>
              <HostView />
            </If>
          </>
        ) : null}
        <View class="flex-1" />
        <Text>{`${props.name} end`}</Text>
      </View>
    </Page>
  );
}

mount(() => (
  <AppShell
    title="Keyboard"
    sections={[
      {
        id: 'own',
        label: 'Own',
        icon: IconList,
        content: () => <Fill name="Own" />,
      },
      {
        id: 'hosted',
        label: 'Hosted',
        icon: IconHash,
        content: () => <Fill name="Hosted" hosts />,
      },
    ]}
  />
));
