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
import { showOnce, unsure } from './once';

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
      await unsure(
        showOnce(async () => {
          const secret = await ctx.instance.newWebhookSecret(id);
          return {
            title: () => t('webhook.secretTitle'),
            description: () => t('webhook.secretDescription'),
            value: `${to}?secret=${encodeURIComponent(secret)}`,
            copy: () => t('webhook.copy'),
            copied: () => t('webhook.copied'),
            copyFailed: () => t('webhook.copyFailed'),
          };
        }),
        () => t('webhook.unsure', { app: name }),
      );
    } catch (error) {
      Toast.error(t('webhook.newSecretFailed'), errorText(error));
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
