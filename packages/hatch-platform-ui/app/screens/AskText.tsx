import { effect, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Button, Dialog, Stack, TextField } from '@hatch/ui';
import { isCancelled } from './context';

/**
 * A dialog that asks for one text and does something with it. It stays open,
 * with the reason under the field, when that fails, and until it is done.
 */
export function AskText(props: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  label: string;
  hint?: string;
  /** What the field starts with. */
  initial?: string;
  maxLength?: number;
  /** What is wrong with the text, once there is some. */
  problem?: (text: string) => string | undefined;
  /** Whether the text will do; default: any text will. */
  ready?: (text: string) => boolean;
  action: string;
  destructive?: boolean;
  onAnswer: (text: string) => Promise<void>;
  /** Words for why `onAnswer` failed. */
  failure: (error: unknown) => string;
  /** Over the field. */
  children?: JSX.Element;
}) {
  const typed = signal('');
  const failed = signal<unknown>(null);
  const working = signal(false);
  effect(() => {
    if (!props.open) return;
    untracked(() => {
      typed.set(props.initial ?? '');
      failed.set(null);
    });
  });
  const text = () => typed().trim();
  const ready = () => (props.ready ? props.ready(text()) : text() !== '');
  const answer = async () => {
    if (untracked(working) || !untracked(ready)) return;
    working.set(true);
    failed.set(null);
    try {
      await props.onAnswer(untracked(text));
      props.onClose();
    } catch (error) {
      if (!isCancelled(error)) failed.set(error);
    } finally {
      working.set(false);
    }
  };
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={props.title}
      description={props.description}
      locked={working()}
      actions={
        <Button
          label={props.action}
          kind={props.destructive ? 'danger' : 'primary'}
          loading={working()}
          disabled={!ready()}
          onPress={() => void answer()}
        />
      }
    >
      <Stack gap="lg" align="stretch">
        {props.children}
        <TextField
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
          autoFocus
          label={props.label}
          description={props.hint}
          value={typed()}
          maxLength={props.maxLength}
          onChange={(value) => {
            typed.set(value);
            failed.set(null);
          }}
          onSubmit={() => void answer()}
          error={
            failed() !== null
              ? props.failure(failed())
              : text()
                ? props.problem?.(text())
                : undefined
          }
        />
      </Stack>
    </Dialog>
  );
}
