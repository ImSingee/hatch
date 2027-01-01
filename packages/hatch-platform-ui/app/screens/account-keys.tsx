/**
 * The user's API keys. A new key's value comes once, in the answer that made
 * it: it is kept in the dialog alone, which only its own button closes.
 */
import { View, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  DatePicker,
  Dialog,
  Each,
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
  Row,
  Select,
  Stack,
  Text,
  TextField,
  Toast,
} from '@hatch/ui';
import { IconTerminal2 } from './desk/icons';
import type { FormValues } from '@hatch/ui';
import { mayBeDone } from '../core/errors';
import { MAX_KEY_DAYS, secondsUntilEndOf } from '../core/own-account';
import type { ApiKey } from '../core/own-account';
import { agoText, dateText, errorText } from './context';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';
import { RedIconButton } from './desk/kit';
import { Note } from './desk/Secret';
import { Code, CodeChip, Rich, Words, plain } from './desk/parts';
import { CardEmpty, CardRow, CardRows } from './desk/settings';
import { OnDesk } from './OnDesk';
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
  const desk = DeskModeContext();
  const creating = signal(false);
  const revoke = async (key: ApiKey) => {
    if (
      await AlertDialog.confirm({
        title: t('account.keys.revokeTitle', { name: key.name }),
        description: untracked(desk)
          ? `${plain(t('web.apiKeys.revokeImpact', { key: masked(key) }))} ${t('web.apiKeys.revokePermanent')}`
          : t('account.keys.revokeDescription', { key: masked(key) }),
        confirmLabel: untracked(desk)
          ? t('web.apiKeys.revokeConfirm')
          : t('account.keys.revoke'),
        destructive: true,
      })
    )
      await work.run(key.id, t('account.keys.revokeFailed'), () =>
        instance
          .revokeApiKey(key.id)
          .then(() => {
            if (desk()) Toast.success(t('web.apiKeys.revoked'));
          })
          .finally(read.follow),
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
            size={desk() ? undefined : 'sm'}
            kind={desk() ? 'primary' : 'default'}
            onPress={() => creating.set(true)}
          />
        }
        read={read}
        failedTitle={t('account.keys.loadFailed')}
      >
        {(keys) => (
          <OnDesk
            desk={() => (
              <If
                when={keys().length > 0}
                else={
                  <CardEmpty
                    icon={IconTerminal2}
                    title={t('web.apiKeys.empty')}
                    text={t('web.apiKeys.emptyBody')}
                  />
                }
              >
                <CardRows>
                  <Each of={keys()} key={(key) => key.id}>
                    {(key) => (
                      <CardRow
                        icon={IconTerminal2}
                        tone={
                          expiry(key()).badge?.tone === 'danger'
                            ? 'muted'
                            : 'accent'
                        }
                        title={key().name}
                        marks={
                          <If when={expiry(key()).badge}>
                            {(badge) => (
                              <Badge
                                label={badge().label}
                                tone={badge().tone}
                              />
                            )}
                          </If>
                        }
                        trailing={
                          <RedIconButton
                            icon={IconTrash}
                            label={t('web.apiKeys.revokeName', {
                              name: key().name,
                            })}
                            disabled={work.busy(key().id)}
                            onPress={() => void revoke(key())}
                          />
                        }
                      >
                        <View class="flex-row">
                          <CodeChip text={masked(key())} />
                        </View>
                        <Words size="xs" tone="muted">
                          {[
                            key().createdAt &&
                              t('web.apiKeys.created', {
                                date: dateText(key().createdAt as string),
                              }),
                            expiry(key()).text,
                            key().lastUsedAt
                              ? t('web.apiKeys.lastUsed', {
                                  when: agoText(key().lastUsedAt as string),
                                })
                              : t('web.apiKeys.neverUsed'),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </Words>
                      </CardRow>
                    )}
                  </Each>
                </CardRows>
              </If>
            )}
            else={() => (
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
                          label: t('account.keys.revokeOne', {
                            name: key().name,
                          }),
                          onPress: () => void revoke(key()),
                        },
                      ]}
                    />
                  )}
                />
              </If>
            )}
          />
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

/** The key that was made, as a desk's dialog shows it. */
function MadeKey(props: {
  ctx: Ctx;
  made: { apiKey: ApiKey; key: string };
  onDone: () => void;
}) {
  const copied = signal(false);
  const { copy } = props.ctx.host;
  const press = () =>
    void copy?.(untracked(() => props.made.key)).then(
      () => {
        copied.set(true);
        Toast.success(t('web.apiKeys.copied'));
      },
      () => Toast.error(t('account.keys.copyFailed')),
    );
  const ends = () => {
    const at = props.made.apiKey.expiresAt;
    return at
      ? t('web.apiKeys.expires', { date: dateText(at) })
      : t('web.apiKeys.neverExpires');
  };
  return (
    <View class="gap-4 self-stretch">
      <Note tone="warning" title={t('web.apiKeys.onlyOnce')}>
        {t('web.apiKeys.onlyOnceBody')}
      </Note>
      <View class="gap-1.5 self-stretch">
        <Words strong>
          {t('web.apiKeys.keyFor', { name: props.made.apiKey.name })}
        </Words>
        <Code text={props.made.key} />
        <Rich
          size="xs"
          tone="muted"
          text={`${t('web.apiKeys.headerHint')} ${ends()}`}
        />
      </View>
      <Row gap="sm" justify="end">
        <Button
          label={t('web.common.done')}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the form that had it is gone
          autoFocus={!copy}
          onPress={props.onDone}
        />
        {copy ? (
          <Button
            kind={copied() ? 'tint' : 'primary'}
            icon={copied() ? IconCheck : IconCopy}
            label={
              copied()
                ? t('web.apiKeys.copiedButton')
                : t('web.apiKeys.copyKey')
            }
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the form that had it is gone
            autoFocus
            onPress={press}
          />
        ) : null}
      </Row>
    </View>
  );
}

function NewKey(props: {
  ctx: Ctx;
  open: boolean;
  onClose: () => void;
  /** Also after a failure: the instance may have made one all the same. */
  onCreated: () => void;
}) {
  const windows = DeskModeContext();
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
  /** When the chosen lifetime ends, in words. */
  const ends = () => {
    const chosen = lifetime();
    if (chosen === 'custom') {
      const date = day();
      return date
        ? t('web.apiKeys.expiresEndOf', { date: dateText(date) })
        : null;
    }
    const days = Number(chosen);
    return Number.isNaN(days)
      ? null
      : t('web.apiKeys.expiresOn', {
          // oxlint-disable-next-line react/purity -- Counted from the moment it is shown.
          date: dateText(new Date(Date.now() + days * DAY_MS).toISOString()),
        });
  };
  const create = async (values: FormValues) => {
    const name = String(values.name).trim();
    busy.set(true);
    try {
      made.set(await props.ctx.instance.createApiKey(name, seconds()));
    } catch (error) {
      // A key may be there that nobody has.
      throw new Error(
        mayBeDone(error) ? t('account.keys.unsure') : errorText(error),
      );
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
      title={
        made()
          ? t('account.keys.made')
          : windows()
            ? t('web.apiKeys.newTitle')
            : t('account.keys.create')
      }
      description={
        made()
          ? windows()
            ? undefined
            : t('account.keys.onlyOnce')
          : t('account.keys.scope')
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
              placeholder={
                windows() ? t('web.apiKeys.namePlaceholder') : undefined
              }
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
                description={
                  windows() ? undefined : t('account.keys.dayDescription')
                }
                value={day()}
                onChange={day.set}
              />
            </If>
            <If when={lifetime() === 'never'}>
              <Text size="sm" tone="warning">
                {t('account.keys.neverWarning')}
              </Text>
            </If>
            <If when={windows() && ends()}>
              {(text) => (
                <Words size="xs" tone="muted">
                  {text()}
                </Words>
              )}
            </If>
            <OnDesk
              desk={() => (
                <Row gap="sm" justify="end">
                  <Button
                    label={t('web.common.cancel')}
                    disabled={busy()}
                    onPress={close}
                  />
                  <Button
                    type="submit"
                    kind="primary"
                    label={t('account.keys.createKey')}
                  />
                </Row>
              )}
              else={() => (
                <Button
                  type="submit"
                  kind="primary"
                  label={t('account.keys.createKey')}
                />
              )}
            />
          </Form>
        }
      >
        {(shown) => (
          <OnDesk
            desk={() => (
              <MadeKey ctx={props.ctx} made={shown()} onDone={close} />
            )}
            else={() => (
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
                      copied()
                        ? t('account.keys.copied')
                        : t('account.keys.copy')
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
          />
        )}
      </If>
    </Dialog>
  );
}
