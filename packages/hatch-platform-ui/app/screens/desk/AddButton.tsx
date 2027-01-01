import { Button, IconPlus } from '@hatch/ui';
import { DeskModeContext } from '../desk-mode';

/** Adds to the list it is over. */
export function AddButton(props: { label: string; onPress: () => void }) {
  const windows = DeskModeContext();
  return (
    <Button
      size={windows() ? 'md' : 'sm'}
      icon={IconPlus}
      label={props.label}
      onPress={props.onPress}
    />
  );
}
