/**
 * A form in a window over a page. From the first change on, only its Cancel
 * leaves it, and a browser asks before the page goes; while it is being sent,
 * nothing does.
 */
import { effect, signal, untracked } from 'nsh';
import type { JSX, Signal } from 'nsh';
import { t } from 'nsh/i18n';
import { Button, Form, Row } from '@hatch/ui';
import type { FormValues } from '@hatch/ui';
import { FormDialog } from './FormDialog';

/** The window a form is in. */
export type Edit = {
  changed: () => void;
  sending: () => boolean;
  /** Runs `save` and leaves. A failure stays in the form. */
  send: (save: () => Promise<void>) => Promise<void>;
  close: () => void;
};

export function EditWindow<T extends object>(props: {
  /** What it is about; `null`: closed. */
  of: Signal<T | null>;
  /** Whether a window of the page holds what would be lost: one for all of
   * them, as one is open at a time. */
  unsaved: Signal<boolean>;
  title: (of: T) => string;
  description?: (of: T) => string;
  size?: 'sm' | 'md' | 'lg';
  children: (of: T, edit: Edit) => JSX.Element;
}) {
  const { of: opened, unsaved } = props;
  effect(() => {
    if (opened() === null) unsaved.set(false);
  });
  return (
    <FormDialog
      of={opened()}
      title={props.title}
      description={props.description}
      size={props.size}
      onClose={() => opened.set(null)}
    >
      {(of, hold) => {
        const sending = signal(false);
        const changed = () => {
          hold(true);
          unsaved.set(true);
        };
        const close = () => {
          // Not another one, opened since.
          if (untracked(opened) === of) opened.set(null);
        };
        return props.children(of, {
          changed,
          sending,
          close,
          async send(save) {
            changed();
            sending.set(true);
            try {
              await save();
            } finally {
              sending.set(false);
            }
            close();
          },
        });
      }}
    </FormDialog>
  );
}

/** The form of an `EditWindow`, with its Cancel and its submit button. */
export function EditForm(props: {
  id: string;
  edit: Edit;
  initialValues?: FormValues;
  /** What the form keeps besides its named fields. */
  state?: () => unknown;
  /** The field `name` needs more than spaces. */
  needsName?: boolean;
  validate?: (values: FormValues) => Record<string, string> | undefined;
  submitLabel: string;
  onSave: (values: FormValues) => Promise<void>;
  children?: JSX.Element;
}) {
  const { edit } = props;
  let made = false;
  effect(() => {
    props.state?.();
    if (made) untracked(edit.changed);
    made = true;
  });
  return (
    <Form
      id={props.id}
      // A window that asks before it goes needs no draft.
      saveDraft={false}
      // What is typed while it is sent would go with the window.
      disabled={edit.sending()}
      initialValues={props.initialValues}
      onChange={edit.changed}
      validate={(values) => ({
        ...(props.needsName && !String(values.name ?? '').trim()
          ? { name: t('common.required') }
          : {}),
        ...props.validate?.(values),
      })}
      onSubmit={(values) => edit.send(() => props.onSave(values))}
    >
      {props.children}
      <Row justify="end" gap="sm">
        <Button
          label={t('common.cancel')}
          disabled={edit.sending()}
          onPress={edit.close}
        />
        <Button type="submit" kind="primary" label={props.submitLabel} />
      </Row>
    </Form>
  );
}
