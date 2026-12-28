/** The keys and values an App keeps, which the user can add, change and
 * delete. A secret value can only be replaced. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  EmptyState,
  Form,
  IconKey,
  IconPlus,
  If,
  List,
  ListItem,
  Row,
  Stack,
  Switch,
  TextArea,
  TextField,
  Toast,
} from '@hatch/ui';
import { appPartRequests, keyProblem } from '../core/app-parts';
import type { KeyProblem, KeyValue } from '../core/app-parts';
import { errorText, exactTime, isCancelled } from './context';
import type { Ctx } from './context';
import { FormDialog } from './FormDialog';
import type { Hold } from './FormDialog';
import { MoreButton, createPages } from './pages';
import { ReadPage } from './ReadPage';

type Requests = ReturnType<typeof appPartRequests>;

/** `null`: a new one. */
type Opened = { entry: KeyValue | null };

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
                    onPress={() => opened.set({ entry: untracked(entry) })}
                  />
                )}
              />
            </If>
            <Row gap="sm" wrap>
              <Button
                label={t('appKeys.add')}
                icon={IconPlus}
                onPress={() => opened.set({ entry: null })}
              />
              <MoreButton pages={keys} label={t('appKeys.more')} />
            </Row>
          </Stack>
        )}
      </ReadPage>
      <FormDialog
        of={opened()}
        size="lg"
        title={({ entry }) =>
          entry ? t('appKeys.editTitle') : t('appKeys.addTitle')
        }
        description={({ entry }) => entry?.key ?? t('appKeys.addHint')}
        onClose={() => opened.set(null)}
      >
        {({ entry }, hold) => (
          <KeyForm
            requests={requests}
            entry={entry}
            hold={hold}
            onClose={() => opened.set(null)}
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

function KeyForm(props: {
  requests: Requests;
  entry: KeyValue | null;
  hold: Hold;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { requests, entry } = props;
  /** The value the instance keeps is not known here. */
  const hidden = entry?.secret === true;
  const key = signal(entry?.key ?? '');
  const value = signal(entry?.value ?? '');
  const secret = signal(hidden);
  const working = signal(false);
  const work = async (change: () => Promise<void>) => {
    props.hold(true);
    working.set(true);
    try {
      await change();
    } finally {
      working.set(false);
      // Also after a failure: the App may have changed it meanwhile.
      props.onChanged();
    }
    props.onClose();
  };
  const save = () =>
    work(async () => {
      const name = untracked(key).trim();
      if (!entry && (await requests.hasKey(name)))
        throw new Error(t('appKeys.taken'));
      await requests.setKey(name, untracked(value), untracked(secret));
      Toast.success(entry ? t('appKeys.saved') : t('appKeys.added'));
    });
  const remove = async (name: string) => {
    if (
      !(await AlertDialog.confirm({
        title: t('appKeys.deleteTitle'),
        description: t('appKeys.deleteDescription', { key: name }),
        confirmLabel: t('appKeys.delete'),
        destructive: true,
      }))
    )
      return;
    try {
      await work(async () => {
        await requests.removeKey(name);
        Toast.success(t('appKeys.deleted'));
      });
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('appKeys.deleteFailed'), errorText(error));
    }
  };
  const edit = (change: () => void) => {
    change();
    props.hold(true);
  };
  return (
    <Form
      id="app-key"
      saveDraft={false}
      validate={(): Record<string, string> => {
        const problem = keyProblem(untracked(key), untracked(value));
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
          label={t('appKeys.key')}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
          autoFocus
          value={key()}
          onChange={(now) => edit(() => key.set(now))}
        />
      )}
      <TextArea
        name="value"
        kind="code"
        label={hidden ? t('appKeys.newValue') : t('appKeys.value')}
        description={hidden ? t('appKeys.newValueHint') : undefined}
        rows={3}
        maxRows={12}
        value={value()}
        onChange={(now) => edit(() => value.set(now))}
      />
      <Switch
        label={t('appKeys.secret')}
        description={t('appKeys.secretHint')}
        checked={secret()}
        onChange={(on) => edit(() => secret.set(on))}
      />
      <Row gap="sm" justify={entry ? 'between' : 'end'} wrap>
        {entry ? (
          <Button
            label={t('appKeys.delete')}
            kind="danger-tint"
            disabled={working()}
            onPress={() => void remove(entry.key)}
          />
        ) : null}
        <Row gap="sm">
          <Button
            label={t('appKeys.cancel')}
            disabled={working()}
            onPress={props.onClose}
          />
          <Button
            type="submit"
            kind="primary"
            label={entry ? t('appKeys.save') : t('appKeys.addAction')}
          />
        </Row>
      </Row>
    </Form>
  );
}
