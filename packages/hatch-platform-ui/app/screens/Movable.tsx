/**
 * An entry the mouse takes to another place among its kind: a row of a list,
 * or a tile of a grid. A line shows where it would go. A finger's long press
 * opens the entry's menu, which moves it too.
 */
import { View, platform } from 'nsh';
import type { JSX } from 'nsh';
import { signal } from '@hatch/ui';

export function Movable(props: {
  /** What it is: only entries of one kind go among each other. */
  kind: string;
  id: string;
  /** Whether the entries follow each other down or across. */
  along: 'down' | 'across';
  /** The entry `id` was let go before or after this one. */
  onPlace: (id: string, side: 'before' | 'after') => void;
  children: JSX.Element;
}) {
  const line = signal<'before' | 'after' | null>(null);
  const across = props.along === 'across';
  const sideAt = (event: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) =>
    (across ? event.x < event.width / 2 : event.y < event.height / 2)
      ? 'before'
      : 'after';
  const idOf = (value: unknown): string | null =>
    typeof value === 'object' &&
    value !== null &&
    'movable' in value &&
    value.movable === props.kind &&
    'id' in value &&
    typeof value.id === 'string'
      ? value.id
      : null;
  const at = () =>
    across
      ? `inset-y-0 w-0.5 ${line() === 'after' ? 'right-0' : 'left-0'}`
      : `inset-x-0 h-0.5 ${line() === 'after' ? 'bottom-0' : 'top-0'}`;
  if (!platform.desktop) return props.children;
  return (
    <View
      class="min-w-0"
      dragValue={{ movable: props.kind, id: props.id }}
      canDrop={(value) => idOf(value) !== null && idOf(value) !== props.id}
      onDragOver={(event) => line.set(sideAt(event))}
      onDragLeave={() => line.set(null)}
      onDrop={(event) => {
        line.set(null);
        const id = idOf(event.value);
        if (id !== null) props.onPlace(id, sideAt(event));
      }}
    >
      {props.children}
      <View
        style={{ pointerEvents: 'none' }}
        class={`absolute bg-primary ${at()} ${line() ? '' : 'opacity-0'}`}
      />
    </View>
  );
}
