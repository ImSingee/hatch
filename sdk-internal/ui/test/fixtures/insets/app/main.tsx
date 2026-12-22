import { View } from 'nsh';
import { Button, NavStack, Page, Text, createNavStack, mount } from '@hatch/ui';

/** Two stacks, one above the other: only the upper one is under the status
 * bar, only the lower one over the home indicator. */
function Half(props: { name: string }) {
  const stack = createNavStack([{ page: 'first' }]);
  return (
    <NavStack stack={stack}>
      {(route) => (
        <Page title={`${props.name} ${route.page}`} scroll={false}>
          <View class="flex-1">
            <Button
              label={`Next in ${props.name}`}
              onPress={() => stack.push({ page: 'second' })}
            />
            <View class="flex-1" />
            <Text>{`${props.name} ${route.page} end`}</Text>
          </View>
        </Page>
      )}
    </NavStack>
  );
}

mount(() => (
  <View class="flex-1">
    <View class="flex-1">
      <Half name="Upper" />
    </View>
    <View class="flex-1">
      <Half name="Lower" />
    </View>
  </View>
));
