import { effect, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Button, Dialog, Each, signal } from '@hatch/ui';

/** The form a `FormDialog` shows says when a press beside the window would
 * lose something. */
export type Hold = (held: boolean) => void;

/**
 * A dialog about one thing. `of: null`: closed; what it was about stays while
 * the window leaves, and each opening makes its content anew.
 */
export function FormDialog<T extends object>(props: {
  of: T | null;
  title: (of: T) => string;
  description?: (of: T) => string;
  size?: 'sm' | 'md' | 'lg';
  /** Of a window that only shows something: a button that leaves it. */
  doneLabel?: string;
  onClose: () => void;
  children: (of: T, hold: Hold) => JSX.Element;
}) {
  const shown = signal<T | null>(null);
  const held = signal(false);
  effect(() => {
    const { of } = props;
    if (of)
      untracked(() => {
        shown.set(of);
        held.set(false);
      });
  });
  const said = (text?: (of: T) => string) => {
    const of = shown();
    return of && text ? text(of) : undefined;
  };
  return (
    <Dialog
      open={props.of !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      locked={held()}
      size={props.size}
      title={said(props.title) ?? ''}
      description={said(props.description)}
      actions={
        props.doneLabel ? (
          <Button
            kind="primary"
            label={props.doneLabel}
            onPress={props.onClose}
          />
        ) : undefined
      }
    >
      <Each of={shown() ? [shown() as T] : []}>
        {(of) => untracked(() => props.children(of(), held.set))}
      </Each>
    </Dialog>
  );
}
