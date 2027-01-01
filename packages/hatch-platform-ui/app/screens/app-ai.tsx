/** The AI roles of an App: the model each uses, and what they used. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  Button,
  Card,
  Each,
  EmptyState,
  IconSparkles,
  If,
  List,
  ListItem,
  Row,
  Section,
  Select,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import { appPartRequests } from '../core/app-parts';
import type {
  AiCall,
  AiModel,
  AiRole,
  AiTotal,
  AppAi,
} from '../core/app-parts';
import { errorText, exactTime, isCancelled } from './context';
import type { Ctx } from './context';
import { MoreButton, createPages } from './pages';
import { numberText } from './provider-parts';
import { createRead } from './read';
import { ReadPage } from './ReadPage';
import { ReadPart } from './ReadPart';

/** Two providers can have a model of the same name. */
const nameOf = ({ name, provider }: AiModel) =>
  [name, provider].filter((part) => part).join(' · ');

const option = (model: AiModel, disabled = false) => ({
  value: model.id,
  label: nameOf(model),
  group: model.provider,
  disabled,
});

/** The models to choose from, and the picked one when it is none of them: it
 * is off. */
export function aiOptions(role: AiRole, ai: AppAi) {
  const models = ai.models[role.kind];
  const shown = models.map((model) => option(model));
  const { model } = role;
  return role.picked && model && !models.some(({ id }) => id === model.id)
    ? [option(model, true), ...shown]
    : shown;
}

function unpicked({ picked, model, fromSetting }: AiRole): string {
  if (picked) return t('appAi.default');
  if (!model) return t('appAi.noModel');
  return fromSetting
    ? t('appAi.defaultModel', { model: nameOf(model) })
    : t('appAi.firstModel', { model: nameOf(model) });
}

function problemOf(role: AiRole): string | undefined {
  if (role.unavailable)
    return role.picked ? t('appAi.unavailable') : t('appAi.defaultUnavailable');
  return role.needsReasoning ? t('appAi.needsReasoning') : undefined;
}

/** The instance counts no tokens for the images a model made. */
const amountText = ({
  inputTokens,
  outputTokens,
  images,
}: Pick<AiTotal, 'inputTokens' | 'outputTokens' | 'images'>) =>
  [
    images > 0 && inputTokens + outputTokens === 0
      ? null
      : t('appAi.tokens', {
          input: numberText(inputTokens),
          output: numberText(outputTokens),
        }),
    images > 0
      ? images === 1
        ? t('appAi.images.one')
        : t('appAi.images.other', { count: images })
      : null,
  ]
    .filter((part) => part)
    .join(' · ');

const STATUS = {
  ok: () => ({ label: t('appAi.ok'), tone: 'success' as const }),
  error: () => ({ label: t('appAi.failed'), tone: 'danger' as const }),
  aborted: () => ({ label: t('appAi.cancelled'), tone: 'neutral' as const }),
};

const callText = (call: AiCall) =>
  [
    call.model,
    exactTime(call.createdAt),
    call.status === 'ok' ? amountText(call) : call.errorCode,
  ]
    .filter((part) => part)
    .join(' · ');

export function AppAiPage(props: { ctx: Ctx; appId: string }) {
  const { ctx, appId } = props;
  const requests = appPartRequests(ctx.instance, appId);
  const ai = createRead(ctx, requests.ai);
  const usage = createPages(ctx, requests.usage);
  /** What is being saved: the field shows it already. */
  const saving = signal<{ role: string; model: string | null } | null>(null);
  const save = async (role: string, model: string | null) => {
    if (untracked(saving)) return;
    saving.set({ role, model });
    try {
      await requests.setModel(role, model);
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('appAi.saveFailed'), errorText(error));
    } finally {
      await ai.follow();
      saving.set(null);
    }
  };
  const field = (role: () => AiRole, all: () => AppAi) => {
    const pending = () => {
      const job = saving();
      return job?.role === role().name ? job : null;
    };
    const value = () => {
      const job = pending();
      if (job) return job.model;
      return role().picked ? (role().model?.id ?? null) : null;
    };
    return (
      <Select
        label={t('appAi.model')}
        options={aiOptions(role(), all())}
        value={value()}
        placeholder={unpicked(role())}
        searchable
        clearable
        disabled={
          saving() !== null ||
          (!role().picked && all().models[role().kind].length === 0)
        }
        error={pending() ? undefined : problemOf(role())}
        onChange={(model) => void save(untracked(role).name, model)}
      />
    );
  };
  return (
    <ReadPage
      title={t('appAi.title')}
      description={t('appAi.description')}
      read={{
        ...ai,
        async refresh() {
          void usage.read.follow();
          await ai.refresh();
        },
      }}
      failedTitle={t('appAi.loadFailed')}
    >
      {(all) => (
        <>
          <If
            when={all().roles.length > 0}
            else={<EmptyState icon={IconSparkles} title={t('appAi.none')} />}
          >
            <Stack gap="md" align="stretch">
              <Each of={all().roles} key={(role) => role.name}>
                {(role) => (
                  <Card padding="md">
                    <Stack gap="md" align="stretch">
                      <Stack gap="xs">
                        <Row gap="sm" wrap>
                          <Text weight="strong">{role().name}</Text>
                          <Badge
                            label={
                              role().kind === 'image'
                                ? t('appAi.image')
                                : t('appAi.chat')
                            }
                          />
                        </Row>
                        <If when={role().description}>
                          <Text size="sm" tone="muted">
                            {role().description}
                          </Text>
                        </If>
                      </Stack>
                      {field(role, all)}
                    </Stack>
                  </Card>
                )}
              </Each>
              <Row>
                <Button
                  size="sm"
                  label={t('appAi.providers')}
                  onPress={() => ctx.openHere('/settings/providers')}
                />
              </Row>
            </Stack>
          </If>
          <ReadPart
            title={t('appAi.month')}
            read={usage.read}
            failedTitle={t('appAi.usageFailed')}
          >
            {(shown) => (
              <If
                when={shown().first.month.length > 0}
                else={<Text tone="muted">{t('appAi.noCalls')}</Text>}
              >
                <List
                  items={shown().first.month}
                  getKey={({ role, model, provider }) =>
                    JSON.stringify([role, model, provider])
                  }
                  renderItem={(total) => (
                    <ListItem
                      title={total().role}
                      description={[
                        total().model,
                        total().provider,
                        amountText(total()),
                      ]
                        .filter((part) => part)
                        .join(' · ')}
                      wrap
                      value={
                        total().calls === 1
                          ? t('appAi.calls.one')
                          : t('appAi.calls.other', { count: total().calls })
                      }
                    />
                  )}
                />
              </If>
            )}
          </ReadPart>
          <If when={usage.read.value()?.items.length}>
            <Section title={t('appAi.recent')}>
              <Stack gap="md" align="stretch">
                <List
                  items={usage.read.value()?.items ?? []}
                  getKey={(call) => call.id}
                  renderItem={(call) => (
                    <ListItem
                      title={call().role}
                      description={callText(call())}
                      wrap
                      badge={STATUS[call().status]()}
                    />
                  )}
                />
                <MoreButton pages={usage} label={t('appAi.older')} />
              </Stack>
            </Section>
          </If>
        </>
      )}
    </ReadPage>
  );
}
