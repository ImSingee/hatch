/**
 * A field for a message already written, to change its words and mentions:
 * the composer's field with a label, in a form or a dialog.
 */
import { Text, View } from 'nsh';
import type { JSX } from 'nsh';
import { Field, WELL, WELL_TEXT, wellState } from '../input/Field';
import { messageField } from './message-field';
import type { ComposerMentions } from './message-field';

export type MentionFieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  mentions: ComposerMentions;
  /** Return was pressed, where it starts no line (not on touch): while the
   * list of mentions is open it picks from that. */
  onSubmit?: () => void;
  maxLength?: number;
  disabled?: boolean;
  /** Takes the keyboard as it shows, as `TextField`'s does. */
  autoFocus?: boolean;
};

export function MentionField(props: MentionFieldProps): JSX.Element {
  const field = messageField(props, {
    onReturn: () => {
      if (!field.mention.waiting()) props.onSubmit?.();
    },
  });
  return (
    <Field label={props.label}>
      <View
        class={`${WELL} items-start py-2 min-h-20 ${wellState(false, props.disabled === true)}`}
        ref={(ref) => field.frame.set(ref)}
        onLayout={(event) => field.frameWidth.set(event.bounds.size.width)}
      >
        {field.list}
        {field.input(`flex-1 ${WELL_TEXT}`)}
      </View>
      {props.maxLength !== undefined ? (
        <Text class="self-end text-caption text-muted-foreground">
          {`${field.get().length} / ${props.maxLength}`}
        </Text>
      ) : null}
    </Field>
  );
}
