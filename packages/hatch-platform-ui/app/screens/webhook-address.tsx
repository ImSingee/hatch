/**
 * A webhook's address, for whoever shows one (a task, an App): what to call,
 * Copy, and New secret where the address needs the App's secret. No answer
 * of the instance names the secret in use, so the address stands here
 * without it, and with it once, when the user made a new one.
 */
import { signal, untracked } from 'nsh';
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
import { errorText } from './context';
import type { Ctx } from './context';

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
  /** The address with the secret just made: it is kept here alone. */
  const withSecret = signal<string | null>(null);
  /** Whether that was copied, said in its dialog: a phone draws a toast
   * under it. */
  const copied = signal<boolean | null>(null);
  const making = signal(false);
  const makeSecret = async () => {
    const { id, name } = untracked(props.app);
    const to = untracked(address);
    if (untracked(making)) return;
    if (
      !(await AlertDialog.confirm({
        title: t('webhook.newSecretTitle'),
        description: t('webhook.newSecretDescription', { app: name }),
        confirmLabel: t('webhook.newSecret'),
        destructive: true,
      }))
    )
      return;
    making.set(true);
    try {
      const secret = await ctx.instance.newWebhookSecret(id);
      copied.set(null);
      withSecret.set(`${to}?secret=${encodeURIComponent(secret)}`);
    } catch (error) {
      Toast.error(t('webhook.newSecretFailed'), errorText(error));
    } finally {
      making.set(false);
    }
  };
  return (
    <>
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
                loading={making()}
                onPress={() => void makeSecret()}
              />
            </If>
          </Row>
        </Stack>
      </Card>
      <Dialog
        open={withSecret() !== null}
        onOpenChange={(open) => {
          if (!open) withSecret.set(null);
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
                  void copy(untracked(withSecret) ?? '').then(
                    () => copied.set(true),
                    () => copied.set(false),
                  )
                }
              />
            ) : null}
            <Button
              kind="primary"
              label={t('webhook.done')}
              onPress={() => withSecret.set(null)}
            />
          </>
        }
      >
        <Stack gap="sm" align="stretch">
          <Text mono selectable>
            {withSecret() ?? ''}
          </Text>
          <If when={copied() === false}>
            <Text size="sm" tone="danger">
              {t('webhook.copyFailed')}
            </Text>
          </If>
        </Stack>
      </Dialog>
    </>
  );
}
