/** The keys and values an App keeps, which the user can add, change and
 * delete. A secret value can only be replaced. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Each,
  EmptyState,
  Form,
  IconKey,
  IconPlus,
  If,
  List,
  ListItem,
  Row,
  Skeleton,
  Stack,
  Switch,
  TextArea,
  TextField,
  Toast,
} from '@hatch/ui';
import { appPartRequests, keyProblem } from '../core/app-parts';
import type { KeyProblem, KeyValue } from '../core/app-parts';
import { UiError, mayBeDone } from '../core/errors';
import { errorText, exactTime, isCancelled } from './context';
import type { Ctx } from './context';
import { FormDialog } from './FormDialog';
import type { Hold } from './FormDialog';
import { MoreButton, createPages } from './pages';
import { ReadPage } from './ReadPage';

type Requests = ReturnType<typeof appPartRequests>;

/** `null`: a new one. */
type Opened = { key: string | null };

/** How much of a value a row shows. */
const SHOWN = 200;

const valueText = ({ value }: KeyValue) =>
  value === null
    ? t('appKeys.hidden')
    : value === ''
      ? t('appKeys.empty')
      : value.slice(0, SHOWN).replace(/\s+/g, ' ');

export function AppKeys(props: { ctx: Ctx; appId: string }) {
  const { ctx, appId } = props;
  const requests = appPartRequests(ctx.instance, appId);
  const keys = createPages(ctx, requests.keys);
  const opened = signal<Opened | null>(null);
  const written = signal(false);
  ctx.holdsUnsaved(() => opened() !== null && written());
  const open = (key: string | null) => {
    written.set(false);
    opened.set({ key });
  };
  return (
    <>
      <ReadPage
        title={t('appKeys.title')}
        description={t('appKeys.description')}
        read={keys.read}
        failedTitle={t('appKeys.loadFailed')}
      >
        {(shown) => (
          <Stack gap="md" align="stretch">
            <If
              when={shown().items.length > 0}
              else={<EmptyState icon={IconKey} title={t('appKeys.none')} />}
            >
              <List
                items={shown().items}
                getKey={(entry) => entry.key}
                renderItem={(entry) => (
                  <ListItem
                    title={entry().key}
                    description={[
                      valueText(entry()),
                      exactTime(entry().updatedAt),
                    ].join(' · ')}
                    badge={
                      entry().secret
                        ? { label: t('appKeys.secretBadge'), tone: 'neutral' }
                        : undefined
                    }
                    onPress={() => open(untracked(entry).key)}
                  />
                )}
              />
            </If>
            <Row gap="sm" wrap>
              <Button
                label={t('web.ops.kv.addKey')}
                icon={IconPlus}
                onPress={() => open(null)}
              />
              <MoreButton pages={keys} label={t('appKeys.more')} />
            </Row>
          </Stack>
        )}
      </ReadPage>
      <FormDialog
        of={opened()}
        size="lg"
        title={({ key }) =>
          key === null ? t('web.ops.kv.addTitle') : t('appKeys.editTitle')
        }
        description={({ key }) => key ?? t('appKeys.addHint')}
        onClose={() => opened.set(null)}
      >
        {(of, hold) => (
          <KeyEditor
            requests={requests}
            of={of}
            hold={hold}
            onWritten={written.set}
            onClose={() => {
              // Not another one, opened since.
              if (untracked(opened) === of) opened.set(null);
            }}
            onChanged={() => void keys.read.follow()}
          />
        )}
      </FormDialog>
    </>
  );
}

function problemText(problem: KeyProblem): string {
  switch (problem) {
    case 'key':
      return t('appKeys.needsKey');
    case 'keyLong':
      return t('appKeys.keyLong');
    case 'keyLetters':
      return t('appKeys.keyLetters');
    case 'valueLong':
      return t('appKeys.valueLong');
  }
}

/** Reads the key again when it is opened: the App may have changed it since
 * the list was read. */
export function KeyEditor(props: KeyFormProps & { of: Opened }) {
  const { of, requests } = props;
  const state = signal<{ entry: KeyValue | null } | { error: unknown } | null>(
    of.key === null ? { entry: null } : null,
  );
  const load = async (name: string) => {
    state.set(null);
    try {
      state.set({ entry: await requests.key(name) });
    } catch (error) {
      if (!isCancelled(error)) state.set({ error });
    }
  };
  if (of.key !== null) void load(of.key);
  return (
    <Each of={[state()]}>
      {(now) =>
        untracked(() => {
          const current = now();
          if (!current) return <Skeleton lines={3} />;
          if ('error' in current)
            return (
              <EmptyState
                title={t('appKeys.readFailed')}
                description={keyFailureText(current.error)}
                action={{
                  label: t('app.retry'),
                  onPress: () => void load(of.key ?? ''),
                }}
              />
            );
          if (of.key !== null && !current.entry)
            return (
              <EmptyState
                title={t('appKeys.gone')}
                action={{
                  label: t('appKeys.close'),
                  onPress: () => {
                    props.onChanged();
                    props.onClose();
                  },
                }}
              />
            );
          return <KeyForm {...props} entry={current.entry} />;
        })
      }
    </Each>
  );
}

/** Why the instance did not take a change. */
export function keyFailureText(error: unknown): string {
  if (error instanceof UiError)
    switch (error.code) {
      case 'conflict':
        return t('appKeys.full');
      case 'not_found':
        return t('appKeys.unavailable');
    }
  return errorText(error);
}

type KeyFormProps = {
  /** Deleting it is offered elsewhere. */
  plain?: boolean;
  requests: Requests;
  hold: Hold;
  /** Something is written that is not saved. */
  onWritten: (written: boolean) => void;
  onClose: () => void;
  onChanged: () => void;
};

function KeyForm(props: KeyFormProps & { entry: KeyValue | null }) {
  const { requests, entry } = props;
  /** The value the instance keeps is not known here. */
  const hidden = entry?.secret === true;
  const key = signal(entry?.key ?? '');
  const value = signal(entry?.value ?? '');
  const secret = signal(hidden);
  /** What the instance is asked to do. Leaving meanwhile, or asking for
   * both, would let the end of one meet what came after it. */
  const busy = signal<'save' | 'delete' | null>(null);
  /** The key as it was before what is written here. */
  const base = signal(entry);
  const close = () => {
    props.onWritten(false);
    props.onClose();
  };
  /** Whether what is written may take the place of what is there now. */
  const mayReplace = async (now: KeyValue | null) => {
    // Also a new one whose first saving was not answered.
    const known = untracked(base);
    if (now && now.key === known?.key && now.updatedAt === known.updatedAt)
      return true;
    if (!entry) {
      if (now) throw new Error(t('appKeys.taken'));
      return true;
    }
    return AlertDialog.confirm({
      title: now ? t('appKeys.changedTitle') : t('appKeys.goneTitle'),
      description: now
        ? t('appKeys.changedDescription')
        : t('appKeys.goneDescription'),
      confirmLabel: now ? t('appKeys.replace') : t('appKeys.addAgain'),
      destructive: now !== null,
    });
  };
  const save = async () => {
    const name = entry?.key ?? untracked(key).trim();
    const text = untracked(value);
    const hide = untracked(secret);
    /** Also what a save whose answer was lost has left. */
    const isThere = (now: KeyValue | null) =>
      now !== null && now.value === text && now.secret === hide;
    if (isThere(entry)) {
      // The list may still show an older one.
      props.onChanged();
      close();
      return;
    }
    props.hold(true);
    busy.set('save');
    try {
      const now = await requests.key(name);
      if (!isThere(now)) {
        if (!(await mayReplace(now))) return;
        try {
          await requests.setKey(name, text, hide);
        } catch (error) {
          // A secret does not say whether it is the one written here.
          const left = mayBeDone(error)
            ? await requests.key(name).catch(() => null)
            : null;
          if (isThere(left) || (left?.secret && hide)) base.set(left);
          throw error;
        }
      }
    } catch (error) {
      if (isCancelled(error) || !(error instanceof UiError)) throw error;
      throw new Error(keyFailureText(error));
    } finally {
      busy.set(null);
      // Also after a failure: the App may have changed it meanwhile.
      props.onChanged();
    }
    Toast.success(entry ? t('web.ops.kv.updated') : t('web.ops.kv.added'));
    close();
  };
  const remove = async (name: string) => {
    if (
      !(await AlertDialog.confirm({
        title: t('web.ops.kv.deleteTitle'),
        description: t('appKeys.deleteDescription', { key: name }),
        confirmLabel: t('appKeys.delete'),
        destructive: true,
      }))
    )
      return;
    props.hold(true);
    busy.set('delete');
    try {
      await requests.removeKey(name);
      Toast.success(t('web.ops.kv.deleted'));
      close();
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('appKeys.deleteFailed'), keyFailureText(error));
    } finally {
      busy.set(null);
      props.onChanged();
    }
  };
  const edit = (change: () => void) => {
    change();
    props.hold(true);
    props.onWritten(true);
  };
  return (
    <Form
      id="app-key"
      saveDraft={false}
      // The window closes with the answer, and what is typed until then with it.
      disabled={busy() !== null}
      validate={(): Record<string, string> => {
        const problem = keyProblem(
          entry ? null : untracked(key),
          untracked(value),
        );
        if (problem)
          return {
            [problem === 'valueLong' ? 'value' : 'key']: problemText(problem),
          };
        // Saved empty, it would replace what no one can see.
        return hidden && !untracked(value)
          ? { value: t('appKeys.needsValue') }
          : {};
      }}
      onSubmit={save}
    >
      {entry ? null : (
        <TextField
          name="key"
          label={t('web.ops.kv.key')}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
          autoFocus
          value={key()}
          onChange={(now) => edit(() => key.set(now))}
        />
      )}
      <TextArea
        name="value"
        kind="code"
        label={hidden ? t('web.ops.kv.newValue') : t('web.ops.kv.value')}
        description={hidden ? t('appKeys.newValueHint') : undefined}
        rows={3}
        maxRows={12}
        value={value()}
        onChange={(now) => edit(() => value.set(now))}
      />
      <Switch
        label={t('web.ops.kv.secretLabel')}
        description={t('appKeys.secretHint')}
        checked={secret()}
        onChange={(on) => edit(() => secret.set(on))}
      />
      <Row gap="sm" justify={entry && !props.plain ? 'between' : 'end'} wrap>
        {entry && !props.plain ? (
          <Button
            label={t('appKeys.delete')}
            kind="danger-tint"
            disabled={busy() !== null}
            onPress={() => void remove(entry.key)}
          />
        ) : null}
        <Row gap="sm">
          <Button
            label={t('web.common.cancel')}
            disabled={busy() !== null}
            onPress={close}
          />
          <Button
            type="submit"
            kind="primary"
            label={entry ? t('web.common.save') : t('web.common.add')}
          />
        </Row>
      </Row>
    </Form>
  );
}
