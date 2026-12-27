/**
 * A webhook's address, for whoever shows one (a task, an App): what to call,
 * Copy, and New secret where the address needs the App's secret. No answer
 * of the instance names the secret in use, so the address stands here
 * without it, and with it once, when the user made a new one.
 */
import { cleanup, effect, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Card,
  Dialog,
  IconCheck,
  IconCopy,
  IconKey,
  If,
  Row,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import { mayBeDone } from '../core/errors';
import { errorText } from './context';
import type { Ctx } from './context';

/** The address with a secret just made: it is kept here alone, also when the
 * user left the page that asked for it. */
const made = signal<string | null>(null);
/** The apps whose secret is being replaced. */
const making = signal<readonly string[]>([]);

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
  const address = () => ctx.instance.origin + props.path;
  const makeSecret = async () => {
    const { id, name } = untracked(props.app);
    const to = untracked(address);
    if (untracked(making).includes(id)) return;
    if (
      !(await AlertDialog.confirm({
        title: t('webhook.newSecretTitle'),
        description: t('webhook.newSecretDescription', { app: name }),
        confirmLabel: t('webhook.newSecret'),
        destructive: true,
      }))
    )
      return;
    making.set([...untracked(making), id]);
    try {
      const secret = await ctx.instance.newWebhookSecret(id);
      made.set(`${to}?secret=${encodeURIComponent(secret)}`);
    } catch (error) {
      if (mayBeDone(error))
        Toast.show({
          title: t('webhook.unsureTitle'),
          description: t('webhook.unsure', { app: name }),
          tone: 'warning',
          duration: 12,
        });
      else Toast.error(t('webhook.newSecretFailed'), errorText(error));
    } finally {
      making.set(untracked(making).filter((one) => one !== id));
    }
  };
  return (
    <Card padding="md">
      <Stack gap="sm" align="stretch">
        <Text weight="strong">{props.title}</Text>
        <Text size="sm" mono selectable>
          {address()}
        </Text>
        <Text size="sm" tone="muted">
          {props.note}
        </Text>
        <Row gap="sm" wrap>
          {copy ? (
            <Button
              size="sm"
              icon={IconCopy}
              label={t('webhook.copy')}
              onPress={() =>
                void copy(untracked(address)).then(
                  () => Toast.success(t('webhook.copied')),
                  () => Toast.error(t('webhook.copyFailed')),
                )
              }
            />
          ) : null}
          <If when={!props.open}>
            <Button
              size="sm"
              icon={IconKey}
              label={t('webhook.newSecret')}
              loading={making().includes(props.app().id)}
              onPress={() => void makeSecret()}
            />
          </If>
        </Row>
      </Stack>
    </Card>
  );
}

/** The address with the new secret, shown once: mounted once, over every
 * page, so that it outlives the page that asked for it. */
export function NewWebhookAddress(props: { ctx: Ctx }) {
  const { copy } = props.ctx.host;
  /** Whether it was copied, said in the dialog: a phone draws a toast under
   * it. */
  const copied = signal<boolean | null>(null);
  effect(() => {
    if (made() !== null) copied.set(null);
  });
  props.ctx.holdsUnsaved(() => making().length > 0 || made() !== null);
  cleanup(() => made.set(null));
  return (
    <Dialog
      open={made() !== null}
      onOpenChange={(open) => {
        if (!open) made.set(null);
      }}
      locked
      title={t('webhook.secretTitle')}
      description={t('webhook.secretDescription')}
      actions={
        <>
          {copy ? (
            <Button
              icon={copied() ? IconCheck : IconCopy}
              label={copied() ? t('webhook.copied') : t('webhook.copy')}
              onPress={() =>
                void copy(untracked(made) ?? '').then(
                  () => copied.set(true),
                  () => copied.set(false),
                )
              }
            />
          ) : null}
          <Button
            kind="primary"
            label={t('webhook.done')}
            onPress={() => made.set(null)}
          />
        </>
      }
    >
      <Stack gap="sm" align="stretch">
        <Text mono selectable>
          {made() ?? ''}
        </Text>
        <If when={copied() === false}>
          <Text size="sm" tone="danger">
            {t('webhook.copyFailed')}
          </Text>
        </If>
      </Stack>
    </Dialog>
  );
}
