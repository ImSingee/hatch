/** One of a few: side by side on a desk, as its forms have them. */
import { View } from 'nsh';
import { RadioGroup, Select } from '@hatch/ui';
import { OnDesk } from '../OnDesk';
import { Segments } from './kit';
import { Words } from './parts';

export function Choice<T extends string>(props: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  /** Elsewhere all of them show, not only the chosen one. */
  radios?: boolean;
}) {
  const choose = (value: string | null) => {
    const chosen = props.options.find((one) => one.value === value);
    if (chosen) props.onChange(chosen.value);
  };
  return (
    <OnDesk
      desk={() => (
        <View class="gap-1.5 self-stretch">
          <Words strong>{props.label}</Words>
          <Segments
            fill
            label={props.label}
            value={props.value}
            items={props.options.map(({ value, label }) => ({
              id: value,
              label,
            }))}
            onChange={props.onChange}
          />
        </View>
      )}
      else={() =>
        props.radios ? (
          <RadioGroup
            label={props.label}
            options={[...props.options]}
            value={props.value}
            onChange={choose}
          />
        ) : (
          <Select
            label={props.label}
            options={[...props.options]}
            value={props.value}
            onChange={choose}
          />
        )
      }
    />
  );
}
