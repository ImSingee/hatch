/**
 * The user's API keys. A new key's value comes once, in the answer that made
 * it: it is kept in the dialog alone, which only its own button closes.
 */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Card,
  DatePicker,
  Dialog,
  EmptyState,
  Form,
  IconCheck,
  IconCopy,
  IconKey,
  IconPlus,
  IconTrash,
  If,
  List,
  ListItem,
  Select,
  Stack,
  Text,
  TextField,
} from '@hatch/ui';
import type { FormValues } from '@hatch/ui';
import { UiError } from '../core/errors';
import { MAX_KEY_DAYS, secondsUntilEndOf } from '../core/own-account';
import type { ApiKey } from '../core/own-account';
import { agoText, dateText, errorText } from './context';
import type { Ctx } from './context';
import { ReadPart } from './ReadPart';
import { createRead } from './read';
import { createRowWork } from './work';

const DAY_MS = 86_400_000;
const EXPIRES_SOON_DAYS = 7;
const LIFETIMES = ['7', '30', '90', '365', 'custom', 'never'] as const;
const DEFAULT_LIFETIME = '30';

function lifetimeLabel(value: (typeof LIFETIMES)[number]): string {
  switch (value) {
    case 'custom':
      return t('account.keys.custom');
    case 'never':
      return t('account.keys.never');
    case '365':
      return t('account.keys.year');
    default:
      return t('account.keys.days', { count: Number(value) });
  }
}

const masked = (key: ApiKey) => `${key.start}…`;

function expiry(key: ApiKey) {
  if (!key.expiresAt) return { text: t('account.keys.never') };
  const date = dateText(key.expiresAt);
  const left = Date.parse(key.expiresAt) - Date.now();
  if (left <= 0)
    return {
      text: t('account.keys.expiredOn', { date }),
      badge: { label: t('account.keys.expired'), tone: 'danger' as const },
    };
  return {
    text: t('account.keys.expires', { date }),
    badge:
      left <= EXPIRES_SOON_DAYS * DAY_MS
        ? { label: t('account.keys.expiresSoon'), tone: 'warning' as const }
        : undefined,
  };
}

const keyLine = (key: ApiKey) =>
  [
    masked(key),
    key.lastUsedAt
      ? t('account.keys.lastUsed', { when: agoText(key.lastUsedAt) })
      : t('account.keys.neverUsed'),
    expiry(key).text,
    key.createdAt &&
      t('account.keys.created', { date: dateText(key.createdAt) }),
  ]
    .filter((part) => part)
    .join(' · ');

export function ApiKeys(props: { ctx: Ctx }) {
  const { instance } = props.ctx;
  const read = createRead(props.ctx, (stop) => instance.apiKeys(stop));
  const work = createRowWork();
  const creating = signal(false);
  const revoke = async (key: ApiKey) => {
    if (
      await AlertDialog.confirm({
        title: t('account.keys.revokeTitle', { name: key.name }),
        description: t('account.keys.revokeDescription', { key: masked(key) }),
        confirmLabel: t('account.keys.revoke'),
        destructive: true,
      })
    )
      await work.run(key.id, t('account.keys.revokeFailed'), () =>
        instance.revokeApiKey(key.id).finally(read.follow),
      );
  };
  return (
    <>
      <ReadPart
        title={t('account.keys.title')}
        description={t('account.keys.description')}
        actions={
          <Button
            label={t('account.keys.create')}
            icon={IconPlus}
            size="sm"
            onPress={() => creating.set(true)}
          />
        }
        read={read}
        failedTitle={t('account.keys.loadFailed')}
      >
        {(keys) => (
          <If
            when={keys().length > 0}
            else={<EmptyState compact title={t('account.keys.empty')} />}
          >
            <List
              items={keys()}
              getKey={(key) => key.id}
              renderItem={(key) => (
                <ListItem
                  icon={IconKey}
                  title={key().name}
                  description={keyLine(key())}
                  wrap
                  badge={expiry(key()).badge}
                  disabled={work.busy(key().id)}
                  actions={[
                    {
                      icon: IconTrash,
                      label: t('account.keys.revokeOne', { name: key().name }),
                      onPress: () => void revoke(key()),
                    },
                  ]}
                />
              )}
            />
          </If>
        )}
      </ReadPart>
      <NewKey
        ctx={props.ctx}
        open={creating()}
        onClose={() => creating.set(false)}
        onCreated={() => void read.follow()}
      />
    </>
  );
}

function NewKey(props: {
  ctx: Ctx;
  open: boolean;
  onClose: () => void;
  /** Also after a failure: the instance may have made one all the same. */
  onCreated: () => void;
}) {
  const lifetime = signal<string>(DEFAULT_LIFETIME);
  const day = signal<string | null>(null);
  const busy = signal(false);
  const made = signal<{ apiKey: ApiKey; key: string } | null>(null);
  const close = () => {
    props.onClose();
    // Never on screen again, not even while the dialog leaves.
    made.set(null);
    copied.set(null);
    lifetime.set(DEFAULT_LIFETIME);
    day.set(null);
  };
  const seconds = () => {
    const chosen = untracked(lifetime);
    if (chosen === 'never') return null;
    if (chosen !== 'custom') return Number(chosen) * 86_400;
    const date = untracked(day);
    return date ? secondsUntilEndOf(date) : null;
  };
  const validate = (values: FormValues) => {
    const found: Record<string, string> = {};
    if (!String(values.name ?? '').trim())
      found.name = t('account.keys.nameRequired');
    if (untracked(lifetime) === 'custom') {
      if (!untracked(day)) found.day = t('account.keys.dayRequired');
      else if (seconds() === null)
        found.day = t('account.keys.dayInvalid', { days: MAX_KEY_DAYS });
    }
    return found;
  };
  const create = async (values: FormValues) => {
    const name = String(values.name).trim();
    busy.set(true);
    try {
      made.set(await props.ctx.instance.createApiKey(name, seconds()));
    } catch (error) {
      // No answer, one that could not be read, or a failure on the way (a
      // proxy's too): a key may be there that nobody has.
      const unsure =
        !(error instanceof UiError) ||
        error.code === 'network' ||
        error.code === 'invalid_response' ||
        error.code === 'server';
      throw new Error(unsure ? t('account.keys.unsure') : errorText(error));
    } finally {
      busy.set(false);
      props.onCreated();
    }
  };
  /** Said in the dialog: a phone draws a toast under it. */
  const copied = signal<boolean | null>(null);
  const copy = (key: string) =>
    props.ctx.host.copy?.(key).then(
      () => copied.set(true),
      () => copied.set(false),
    );
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      locked={busy() || made() !== null}
      title={made() ? t('account.keys.made') : t('account.keys.create')}
      description={
        made() ? t('account.keys.onlyOnce') : t('account.keys.scope')
      }
    >
      <If
        when={made()}
        else={
          <Form
            id="new-api-key"
            saveDraft={false}
            validate={validate}
            onSubmit={create}
          >
            <TextField
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
              autoFocus
              name="name"
              label={t('account.keys.name')}
              description={t('account.keys.nameDescription')}
              maxLength={100}
              required
            />
            <Select
              label={t('account.keys.lifetime')}
              options={LIFETIMES.map((value) => ({
                value,
                label: lifetimeLabel(value),
              }))}
              value={lifetime()}
              onChange={(value) => lifetime.set(value ?? DEFAULT_LIFETIME)}
            />
            <If when={lifetime() === 'custom'}>
              <DatePicker
                name="day"
                label={t('account.keys.day')}
                description={t('account.keys.dayDescription')}
                value={day()}
                onChange={day.set}
              />
            </If>
            <If when={lifetime() === 'never'}>
              <Text size="sm" tone="warning">
                {t('account.keys.neverWarning')}
              </Text>
            </If>
            <Button
              type="submit"
              kind="primary"
              label={t('account.keys.createKey')}
            />
          </Form>
        }
      >
        {(shown) => (
          <Stack gap="lg" align="stretch">
            <Card padding="md">
              <Stack gap="xs" align="stretch">
                <Text size="sm" weight="strong">
                  {shown().apiKey.name}
                </Text>
                <Text size="sm" tone="muted">
                  {expiry(shown().apiKey).text}
                </Text>
                <Text mono selectable>
                  {shown().key}
                </Text>
              </Stack>
            </Card>
            <Text size="sm" tone="muted">
              {t('account.keys.header')}
            </Text>
            {props.ctx.host.copy ? (
              <Button
                label={
                  copied() ? t('account.keys.copied') : t('account.keys.copy')
                }
                icon={copied() ? IconCheck : IconCopy}
                kind="primary"
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- the form that had it is gone
                autoFocus
                onPress={() => void copy(shown().key)}
              />
            ) : null}
            <If when={copied() === false}>
              <Text size="sm" tone="danger">
                {t('account.keys.copyFailed')}
              </Text>
            </If>
            <Button
              label={t('account.keys.done')}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the form that had it is gone
              autoFocus={!props.ctx.host.copy}
              onPress={close}
            />
          </Stack>
        )}
      </If>
    </Dialog>
  );
}
