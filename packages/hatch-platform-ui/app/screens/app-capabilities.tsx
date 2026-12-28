/** The features of the user's devices an App declares, and whether it may use
 * each. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  Button,
  Card,
  Each,
  EmptyState,
  IconDeviceMobile,
  If,
  Row,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import type { Tone } from '@hatch/ui';
import { appPartRequests } from '../core/app-parts';
import type { Capability } from '../core/app-parts';
import { capabilityName, limitLines } from './capability-words';
import { errorText, exactTime, isCancelled } from './context';
import type { Ctx } from './context';
import { createRead } from './read';
import { ReadPage } from './ReadPage';

const STATE: Record<Capability['state'], { label: () => string; tone: Tone }> =
  {
    granted: { label: () => t('capabilities.granted'), tone: 'success' },
    ungranted: { label: () => t('capabilities.ungranted'), tone: 'neutral' },
    lapsed: { label: () => t('capabilities.lapsed'), tone: 'warning' },
    undeclared: { label: () => t('capabilities.undeclared'), tone: 'neutral' },
  };

/** Granting it would allow the App more than it may now. */
const canGrant = ({ declared, state, partial }: Capability) =>
  declared && (state !== 'granted' || partial);

function grantedText({ grant }: Capability): string | null {
  if (!grant) return null;
  const time = exactTime(grant.at);
  if (!grant.by) return t('capabilities.grantedByGone', { time });
  return 'agent' in grant.by
    ? t('capabilities.grantedByAgent', { time })
    : t('capabilities.grantedBy', { name: grant.by.name, time });
}

export function AppCapabilities(props: { ctx: Ctx; appId: string }) {
  const { ctx, appId } = props;
  const requests = appPartRequests(ctx.instance, appId);
  const read = createRead(ctx, requests.capabilities);
  /** What is being changed: one at a time. */
  const busy = signal(false);
  const change = async (
    failedTitle: string,
    work: () => Promise<unknown>,
    done: string,
  ) => {
    if (untracked(busy)) return;
    busy.set(true);
    try {
      await work();
      Toast.success(done);
    } catch (error) {
      if (!isCancelled(error)) Toast.error(failedTitle, errorText(error));
    } finally {
      await read.follow();
      busy.set(false);
    }
  };
  const grant = (all: Capability[]) =>
    change(
      t('capabilities.grantFailed'),
      async () => {
        for (const { id } of all) await requests.grant(id);
      },
      all.length === 1
        ? t('capabilities.grantDone', { name: capabilityName(all[0].id) })
        : t('capabilities.grantAllDone'),
    );
  const revoke = ({ id }: Capability) =>
    change(
      t('capabilities.revokeFailed'),
      () => requests.revoke(id),
      t('capabilities.revokeDone', { name: capabilityName(id) }),
    );
  return (
    <ReadPage
      title={t('capabilities.title')}
      description={t('capabilities.description')}
      read={read}
      failedTitle={t('capabilities.loadFailed')}
    >
      {(all) => (
        <If
          when={all().length > 0}
          else={
            <EmptyState
              icon={IconDeviceMobile}
              title={t('capabilities.none')}
            />
          }
        >
          <Stack gap="md" align="stretch">
            <If when={all().filter(canGrant).length > 1}>
              <Row>
                <Button
                  label={t('capabilities.grantAll')}
                  kind="primary"
                  disabled={busy()}
                  onPress={() => void grant(untracked(all).filter(canGrant))}
                />
              </Row>
            </If>
            <Each of={all()} key={(one) => one.id}>
              {(one) => (
                <CapabilityCard
                  of={one}
                  busy={busy}
                  onGrant={() => void grant([untracked(one)])}
                  onRevoke={() => void revoke(untracked(one))}
                />
              )}
            </Each>
            <Text size="sm" tone="muted">
              {t('capabilities.applies')}
            </Text>
          </Stack>
        </If>
      )}
    </ReadPage>
  );
}

function CapabilityCard(props: {
  of: () => Capability;
  busy: () => boolean;
  onGrant: () => void;
  onRevoke: () => void;
}) {
  const { of, busy } = props;
  const name = () => capabilityName(of().id);
  /** What it declares; of one no longer declared, what was granted. */
  const limits = () => {
    const { id, declared, limits: own, grant } = of();
    return limitLines(id, declared ? own : (grant?.limits ?? []));
  };
  /** What holds, or no longer does, where that is not all of it. */
  const note = () => {
    const { id, state, partial, grant } = of();
    if (!grant) return null;
    if (state === 'lapsed')
      return [
        t('capabilities.lapsedNote'),
        ...limitLines(id, grant.limits),
      ].join('\n');
    if (!partial) return null;
    const held = limitLines(id, grant.effective);
    return held.length > 0
      ? [t('capabilities.partialNote'), ...held].join('\n')
      : t('capabilities.partialNone');
  };
  /** What stands there is only asked for, or not all of it is granted. */
  const asked = () => of().declared && canGrant(of());
  return (
    <Card padding="md">
      <Stack gap="md" align="stretch">
        <Stack gap="xs">
          <Row gap="sm" wrap>
            <Text weight="strong">{name()}</Text>
            <Badge
              label={
                of().partial && of().state === 'granted'
                  ? t('capabilities.partial')
                  : STATE[of().state].label()
              }
              tone={of().partial ? 'warning' : STATE[of().state].tone}
              dot
            />
            <If when={of().sensitive}>
              <Badge label={t('capabilities.sensitive')} />
            </If>
          </Row>
          <If when={limits().length > 0}>
            <If when={asked()}>
              <Text size="sm">{t('capabilities.asked')}</Text>
            </If>
            <Text size="sm">{limits().join('\n')}</Text>
          </If>
          <If when={note()}>{(text) => <Text size="sm">{text()}</Text>}</If>
          <If when={grantedText(of())}>
            {(text) => (
              <Text size="sm" tone="muted">
                {text()}
              </Text>
            )}
          </If>
        </Stack>
        <Row gap="sm" wrap>
          <If when={canGrant(of())}>
            <Button
              size="sm"
              label={
                of().partial
                  ? t('capabilities.grantRest', { name: name() })
                  : t('capabilities.grant', { name: name() })
              }
              disabled={busy()}
              onPress={props.onGrant}
            />
          </If>
          <If when={of().grant !== null}>
            <Button
              size="sm"
              label={t('capabilities.revoke', { name: name() })}
              disabled={busy()}
              onPress={props.onRevoke}
            />
          </If>
        </Row>
      </Stack>
    </Card>
  );
}
