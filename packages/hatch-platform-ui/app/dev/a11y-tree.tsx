/**
 * Test fixture of both mobile clients (`clients/ios/AppTests/
 * AccessibilityTreeTests`, `clients/android/.../AccessibilityTreeTest`): a
 * scrolling page with the containers of `@hatch/ui` that have names, a page
 * whose title is hidden and a toast with an action. A named container must
 * not stand for what is in it: a screen reader then reads the name and never
 * the content. NSH's headless tests do not have the system's tree.
 */
import { View } from 'nsh';
import {
  AttachmentStrip,
  Button,
  ChatThread,
  DataTable,
  List,
  ListItem,
  mount,
  NavStack,
  Page,
  PageDots,
  RadioGroup,
  Tabs,
  Text,
  Toast,
  createNavStack,
} from '@hatch/ui';

const stack = createNavStack<{ name: string }>([{ name: 'page' }]);
setTimeout(
  () =>
    Toast.show({
      title: 'Bed saved',
      description: 'In the garden',
      duration: 600,
      action: { label: 'Undo bed', onPress: () => {} },
    }),
  500,
);

mount(() => (
  <View class="flex-1">
    <View class="flex-1">
      <NavStack stack={stack}>
        {() => (
          <Page title="Garden">
            <Text>Water in the morning</Text>
            <Button label="Water now" onPress={() => {}} />
            <Tabs
              label="Period"
              items={[
                { id: 'day', label: 'Day' },
                { id: 'week', label: 'Week' },
              ]}
            />
            <RadioGroup
              label="Soil"
              options={[
                { value: 'loam', label: 'Loam' },
                { value: 'sand', label: 'Sand' },
              ]}
            />
            <List title="Beds">
              <ListItem title="North bed" onPress={() => {}} />
              <ListItem title="South bed" />
            </List>
            <AttachmentStrip
              attachments={[{ id: 'plan', name: 'plan.pdf', kind: 'file' }]}
              onRemove={() => {}}
            />
            <PageDots count={3} index={0} />
            <DataTable
              label="Harvest"
              columns={[
                { key: 'crop', title: 'Crop' },
                { key: 'weight', title: 'Weight' },
              ]}
              rows={[{ id: '1', crop: 'Tomato', weight: 12 }]}
            />
            <List>
              <ListItem title="West bed" />
            </List>
            <View class="h-20">
              <ChatThread
                label="Notes"
                items={['Frost tonight']}
                getKey={(note) => note}
                renderItem={(note) => <Text>{note}</Text>}
              />
            </View>
          </Page>
        )}
      </NavStack>
    </View>
    <View class="h-40">
      <Page title="Empty shed" hideTitle>
        <Text>Nothing here yet</Text>
      </Page>
    </View>
  </View>
));
