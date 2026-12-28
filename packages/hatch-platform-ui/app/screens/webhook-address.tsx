/**
 * A webhook's address, for whoever shows one (a task, an App): what to call,
 * with the App's secret in it as others need it, Copy, and New secret. It is
 * shown and copied only while the secret in it is known to be the one in use.
 */
import { effect, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Card,
  IconCopy,
  IconKey,
  IconRefresh,
  If,
  Row,
  Skeleton,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import { mayBeDone } from '../core/errors';
import { errorText } from './context';
import type { Ctx } from './context';
import { createRead } from './read';

/** How often the secret is read while it shows: no event says that another
 * device or the CLI replaced it. */
const READ_MS = 15_000;

/** The Apps whose secret is being replaced, also from a page the user left
 * meanwhile. */
const replacing = signal<readonly string[]>([]);

export function WebhookAddress(props: {
  ctx: Ctx;
  /** The App it belongs to: all webhooks of an App share one secret. */
  app: () => { id: string; name: string };
  title: string;
  /** Its path on the instance, as the instance gave it. */
  path: string;
  /** How to call it. */
  note: string;
  /** The instance asks for no secret: the App looks at the request itself. */
  open?: boolean;
}) {
  const { ctx } = props;
  const { copy } = ctx.host;
  const id = () => props.app().id;
  const read = createRead(
    ctx,
    async (stop) => ({
      secret: untracked(() => props.open)
        ? null
        : await ctx.instance.webhookSecret(untracked(id), stop),
    }),
    { every: () => (props.open ? Infinity : READ_MS) },
  );
  /** The secret is being replaced, or was and is not read again yet. */
  const unknown = signal(false);
  const busy = () => replacing().includes(id());
  let was = false;
  effect(() => {
    const now = busy();
    if (now) unknown.set(true);
    else if (was)
      untracked(
        () =>
          void read.follow().then(() => {
            if (!untracked(busy)) unknown.set(false);
          }),
      );
    was = now;
  });
  const known = () => !busy() && !unknown() && !read.failed();
  /** `null` while it is not known, and where the App has no secret. */
  const address = () => {
    const at = ctx.instance.origin + props.path;
    if (props.open) return at;
    const secret = known() ? read.value()?.secret : null;
    return secret ? `${at}?secret=${encodeURIComponent(secret)}` : null;
  };
  const replace = async () => {
    const app = untracked(props.app);
    if (untracked(replacing).includes(app.id)) return;
    if (
      !(await AlertDialog.confirm({
        title: t('webhook.newSecretTitle'),
        description: t('webhook.newSecretDescription', { app: app.name }),
        confirmLabel: t('webhook.newSecret'),
        destructive: true,
      }))
    )
      return;
    replacing.set([...untracked(replacing), app.id]);
    try {
      await ctx.instance.newWebhookSecret(app.id);
      Toast.success(t('webhook.newSecretMade'));
    } catch (error) {
      if (mayBeDone(error))
        Toast.show({
          title: t('webhook.unsureTitle'),
          description: t('webhook.unsure', { app: app.name }),
          tone: 'warning',
          duration: 12,
        });
      else Toast.error(t('webhook.newSecretFailed'), errorText(error));
    } finally {
      replacing.set(untracked(replacing).filter((one) => one !== app.id));
    }
  };
  return (
    <Card padding="md">
      <Stack gap="sm" align="stretch">
        <Text weight="strong">{props.title}</Text>
        <If
          when={address()}
          else={
            <If
              when={!props.open && !busy() && read.failed()}
              else={
                <If
                  when={known() && read.value()}
                  else={<Skeleton lines={2} />}
                >
                  <Text size="sm">{t('webhook.noSecret')}</Text>
                </If>
              }
            >
              {(error) => (
                <Text size="sm" tone="danger">
                  {`${t('webhook.readFailed')} ${errorText(error())}`}
                </Text>
              )}
            </If>
          }
        >
          {(at) => (
            <Text size="sm" mono selectable>
              {at()}
            </Text>
          )}
        </If>
        <Text size="sm" tone="muted">
          {props.note}
        </Text>
        <Row gap="sm" wrap>
          {copy ? (
            <Button
              size="sm"
              icon={IconCopy}
              label={t('webhook.copy')}
              disabled={address() === null}
              onPress={() => {
                const at = untracked(address);
                if (at !== null)
                  void copy(at).then(
                    () => Toast.success(t('webhook.copied')),
                    () => Toast.error(t('webhook.copyFailed')),
                  );
              }}
            />
          ) : null}
          <If when={!props.open && !busy() && read.failed()}>
            <Button
              size="sm"
              icon={IconRefresh}
              label={t('app.retry')}
              loading={read.asked()}
              onPress={() => void read.refresh()}
            />
          </If>
          <If when={!props.open}>
            <Button
              size="sm"
              icon={IconKey}
              label={t('webhook.newSecret')}
              loading={busy()}
              onPress={() => void replace()}
            />
          </If>
        </Row>
      </Stack>
    </Card>
  );
}
