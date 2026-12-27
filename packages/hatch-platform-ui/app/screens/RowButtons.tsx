import { Each, IconButton, Row } from '@hatch/ui';
import type { IconData } from '@hatch/ui';

/**
 * What can be done with a row's value, as its `control`: always in sight.
 * A `ListItem`'s own `actions` show with a pointer over the row alone.
 */
export function RowButtons(props: {
  items: readonly {
    icon: IconData;
    label: string;
    onPress: () => void;
  }[];
}) {
  return (
    <Row gap="xs">
      <Each of={props.items} key="index">
        {(item) => (
          <IconButton
            icon={item().icon}
            label={item().label}
            onPress={() => item().onPress()}
          />
        )}
      </Each>
    </Row>
  );
}
