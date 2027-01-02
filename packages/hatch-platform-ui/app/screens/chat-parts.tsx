/**
 * The parts of a chat beside its messages: the Agent's request for
 * environment values, the replay of a failed turn, the tray of messages
 * sent while the Agent works and the model picker.
 */
import {
  Scroll,
  cleanup,
  computed,
  effect,
  platform,
  signal,
  untracked,
} from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  Dialog,
  Each,
  IconKey,
  IconPencil,
  IconPlayerPlay,
  IconPlayerStop,
  IconRefresh,
  IconSend,
  IconSettings,
  IconButton,
  IconX,
  If,
  Menu,
  Row,
  Stack,
  Switch,
  Text,
  TextField,
} from '@hatch/ui';
import type { ComposerMention, ComposerMentions, MenuEntry } from '@hatch/ui';
import {
  MentionField,
  onlyMentions,
  trimMentioned,
  deskPhone,
} from '@hatch/ui/surfaces';
import { UiError } from '../core/errors';
import { MAX_MENTIONS, readParts } from '../core/mentions';
import type { AppMention } from '../core/mentions';
import type { ChatItem } from '../core/transcript';
import type {
  ModelChoice,
  PendingMessage,
  RetryState,
  ThinkingLevel,
} from '../core/types';
import type { ChatState } from './chat-state';
import { DeskModeContext } from './desk-mode';
import { chatErrorText } from './context';
import type { Ctx } from './context';
import { levelOf, sameModel, searchModels } from './models-state';
import { IconCpu } from './desk/icons';

type EnvItem = Extract<ChatItem, { kind: 'env' }>;

/** The longest message the instance takes. */
const MAX_MESSAGE = 50_000;

/**
 * The Agent asks for environment values. Each is typed into a hidden field
 * and kept in the chat's memory only, never in storage; it goes to the
 * run's environment route alone and is forgotten once the run took it.
 * Each stays private (kept from the model) unless the user turns that off,
 * as on the Web. Declining stops the reply: the Agent cannot go on without
 * them.
 */
export function EnvCard(props: { chat: ChatState; item: () => EnvItem }) {
  const { chat } = props;
  const desk = DeskModeContext();
  const item = props.item;
  const typed = () => chat.envDrafts()[item().requestId];
  // Only what was chosen or typed here counts: a variable named like a
  // built-in (`toString`) must not read one.
  const isPrivate = (key: string, secret: boolean) => {
    const chosen = typed()?.private;
    return chosen && Object.hasOwn(chosen, key) ? chosen[key] : secret;
  };
  const valueOf = (key: string) => {
    const values = typed()?.values;
    return values && Object.hasOwn(values, key) ? values[key] : '';
  };
  const shared = () =>
    item().variables.filter(
      (variable) => !isPrivate(variable.key, variable.secret),
    ).length;
  const sending = () => chat.envSending() === item().requestId;
  const counts = () => {
    const variables = item().variables.length;
    const values = shared();
    return {
      variables:
        variables === 1
          ? t('chat.env.variableCount.one')
          : t('chat.env.variableCount.other', { count: String(variables) }),
      values:
        values === 1
          ? t('chat.env.valueCount.one')
          : t('chat.env.valueCount.other', { count: String(values) }),
    };
  };

  // Once saved, the card leaves as the Agent goes on.
  const save = () => {
    chat.submitEnv(item()).catch((error: unknown) => {
      chat.report(
        () => t('chat.env.notSaved'),
        error instanceof UiError && error.code === 'conflict'
          ? () => t('chat.env.gone')
          : error,
      );
    });
  };
  const decline = async () => {
    // The request declined is the one shown now, whatever happens while
    // the question is open.
    const { runId, requestId } = item();
    const confirmed = await AlertDialog.confirm({
      title: t('chat.env.declineTitle'),
      description: t('chat.env.declineDescription'),
      confirmLabel: t('chat.env.declineConfirm'),
      cancelLabel: t('agent.cancel'),
      destructive: true,
    });
    if (!confirmed) return;
    chat
      .declineEnv(runId, requestId)
      .catch((error) => chat.report(null, error));
  };

  return (
    <Card title={t('chat.env.title')} description={item().reason || undefined}>
      <Stack gap="md">
        <Text size="sm" tone="muted">
          {t('chat.env.note')}
        </Text>
        <Each of={item().variables} key={(variable) => variable.key}>
          {(variable) => (
            <Stack gap="sm">
              <TextField
                kind="secret"
                revealable
                icon={IconKey}
                label={variable().key}
                description={variable().description || undefined}
                value={valueOf(variable().key)}
                onChange={(value) =>
                  chat.setEnvDraft(item(), (draft) => ({
                    ...draft,
                    values: { ...draft.values, [variable().key]: value },
                  }))
                }
                disabled={sending()}
              />
              <Switch
                label={
                  desk()
                    ? t('web.agent.env.keepPrivate')
                    : t('chat.env.keepPrivate', { key: variable().key })
                }
                description={
                  isPrivate(variable().key, variable().secret)
                    ? t('chat.env.privateDescription')
                    : t('chat.env.sharedDescription')
                }
                checked={isPrivate(variable().key, variable().secret)}
                onChange={(checked) =>
                  chat.setEnvDraft(item(), (draft) => ({
                    ...draft,
                    private: { ...draft.private, [variable().key]: checked },
                  }))
                }
                disabled={sending()}
              />
            </Stack>
          )}
        </Each>
        <Text size="sm" tone={shared() > 0 ? 'warning' : 'muted'}>
          {shared() > 0
            ? t('chat.env.summaryShared', counts())
            : t('chat.env.summaryPrivate', counts())}
        </Text>
        <Row justify="end" wrap>
          <If when={!desk()}>
            <Button
              label={t('chat.env.decline')}
              kind="subtle"
              disabled={sending()}
              onPress={() => void decline()}
            />
          </If>
          <Button
            label={
              desk()
                ? t('web.agent.env.submit', {
                    variables: counts().variables,
                    shared: shared(),
                  })
                : t('chat.env.save')
            }
            kind="primary"
            loading={sending()}
            onPress={save}
          />
        </Row>
      </Stack>
    </Card>
  );
}

function remaining(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Where an automatic retry stands, on this device's clock. */
function autoRetryText(retry: RetryState, at: number | null, now: number) {
  const progress = { attempt: retry.attempt, max: retry.maxAttempts };
  if (at !== null)
    return at > now
      ? t('chat.retry.in', { ...progress, remaining: remaining(at - now) })
      : t('chat.retry.due', progress);
  if (retry.waitingForRunner) return t('chat.retry.waitingForRunner', progress);
  if (retry.attempt > retry.maxAttempts)
    return retry.maxAttempts === 1
      ? t('chat.retry.exhausted.one')
      : t('chat.retry.exhausted.other', { count: String(retry.maxAttempts) });
  return t('chat.retry.stopped');
}

/** The time now, again every second while `counting` holds and the
 * caller's scope lasts. */
function ticking(counting: (now: number) => boolean): () => number {
  const now = signal(Date.now());
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  effect(() => {
    if (!counting(now())) stop();
    else if (timer === undefined) {
      untracked(() => now.set(Date.now()));
      timer = setInterval(() => now.set(Date.now()), 1000);
    }
  });
  cleanup(stop);
  return now;
}

/**
 * The failed turn the instance offers to replay, under its failure: Retry
 * (with the model the next message would use), and the automatic retry's
 * countdown with a way to stop it, as on the Web.
 */
export function RetryRow(props: { chat: ChatState; retry: () => RetryState }) {
  const { when, buttons } = retryParts(props);
  return (
    <Stack gap="sm" align="start">
      {when}
      {buttons}
    </Stack>
  );
}

/** When the turn is tried again by itself, and the buttons: a notice on a
 * desk has them in two places. */
export function retryParts(props: {
  chat: ChatState;
  retry: () => RetryState;
}) {
  const { chat } = props;
  const at = () => {
    const next = props.retry().nextRetryAt;
    return next !== null && props.retry().attempt > 0
      ? Date.parse(next) - chat.clockOffset()
      : null;
  };
  // Only a countdown shown changes with the time.
  const now = ticking((time) => {
    const due = at();
    return due !== null && due > time;
  });
  const scheduled = () =>
    props.retry().attempt > 0 &&
    (at() !== null || props.retry().waitingForRunner);
  const retry = () => {
    chat.retry().catch((error) => {
      chat.report(() => t('chat.retry.failed'), error);
    });
  };
  const stopRetrying = () => {
    chat.stopAutoRetry().catch((error) => {
      chat.report(() => t('chat.retry.stopFailed'), error);
    });
  };
  return {
    when: (
      <If when={props.retry().attempt > 0}>
        <Text size="sm" tone="muted">
          {autoRetryText(props.retry(), at(), now())}
        </Text>
      </If>
    ),
    buttons: (
      <Row wrap>
        <Button
          label={scheduled() ? t('chat.retry.now') : t('chat.retry.retry')}
          icon={IconRefresh}
          size="sm"
          loading={chat.retrying()}
          disabled={chat.stoppingRetry()}
          onPress={retry}
        />
        <If when={scheduled()}>
          <Button
            label={t('chat.retry.stop')}
            icon={IconPlayerStop}
            kind="subtle"
            size="sm"
            loading={chat.stoppingRetry()}
            disabled={chat.retrying()}
            onPress={stopRetrying}
          />
        </If>
      </Row>
    ),
  };
}

/** One message of the tray: its mode, its text and what can be done to it
 * until the run takes it in. */
function PendingRow(props: {
  chat: ChatState;
  message: () => PendingMessage;
  onEdit: (message: PendingMessage) => void;
}) {
  const { chat } = props;
  const message = props.message;
  const files = () => message().images + message().files.length;
  const change = (run: () => Promise<unknown>) => {
    run().catch((error) => {
      chat.report(() => t('chat.pending.failed'), error);
    });
  };
  // The menu is built from these values alone, so reading the chat again
  // while it is open (the same message, a new object) leaves its items in
  // place instead of drawing them anew under the pointer.
  const editable = computed(() => readParts(message().content).complete);
  const mode = computed(() => message().mode);
  const actions = computed((): MenuEntry[] => {
    const busy = chat.trayBusy();
    const steering = mode() === 'steer';
    const now = () => untracked(message);
    const entries: MenuEntry[] = [];
    if (editable())
      entries.push({
        label: t('chat.pending.edit'),
        icon: IconPencil,
        disabled: busy,
        onSelect: () => props.onEdit(now()),
      });
    entries.push(
      {
        label: t('chat.pending.sendNow'),
        icon: IconSend,
        disabled: busy,
        onSelect: () => change(() => chat.sendPendingNow(now())),
      },
      {
        label: steering ? t('chat.pending.toQueue') : t('chat.pending.toSteer'),
        disabled: busy,
        onSelect: () =>
          change(() =>
            chat.setPendingMode(now(), steering ? 'queue' : 'steer'),
          ),
      },
      'separator',
      {
        label: t('chat.pending.cancel'),
        icon: IconX,
        destructive: true,
        disabled: busy,
        onSelect: () => change(() => chat.cancelPending(now())),
      },
    );
    return entries;
  });
  return (
    <Row gap="sm">
      <Badge
        label={
          message().mode === 'steer'
            ? t('chat.pending.steer')
            : t('chat.pending.queue')
        }
        tone={message().mode === 'steer' ? 'accent' : 'neutral'}
      />
      <Stack gap="none" grow>
        <Text size="sm" lines={2}>
          {message().text ||
            (files() > 0 ? t('chat.pending.attachmentsOnly') : '')}
        </Text>
        <If when={files() > 0}>
          <Text size="sm" tone="muted">
            {files() === 1
              ? t('chat.pending.attachments.one')
              : t('chat.pending.attachments.other', {
                  count: String(files()),
                })}
          </Text>
        </If>
      </Stack>
      <If
        when={message().status === 'pending'}
        else={
          <Text size="sm" tone="muted">
            {t('chat.pending.sending')}
          </Text>
        }
      >
        <Menu label={t('chat.pending.actions')} items={actions()} />
      </If>
    </Row>
  );
}

/** What `@` offers in a message: the instance's Apps. */
export function appMentions(ctx: Pick<Ctx, 'mentionApps'>) {
  const { mentionApps } = ctx;
  const options = computed(() =>
    (mentionApps.apps() ?? []).map((app) => ({
      id: app.id,
      name: app.name,
      detail: `/${app.slug}`,
      src: (app.iconPath && mentionApps.icons()[app.iconPath]) || undefined,
    })),
  );
  return (): ComposerMentions => ({
    options: options(),
    state: mentionApps.state(),
    onOpen: () => void mentionApps.load(),
    max: MAX_MENTIONS,
    // The instance refuses a message of mentions alone.
    needsText: true,
    labels: {
      list: t('chat.mention.label'),
      loading: t('chat.mention.loading'),
      failed: t('chat.mention.failed'),
      empty: t('chat.mention.empty'),
      noMatches: t('chat.mention.noMatches'),
    },
  });
}

/**
 * Messages sent while the Agent works, in send order, above the composer:
 * each can be edited (its text, whose mentions stay), sent now (stopping the
 * reply), switched between queue and steer, or cancelled until the run
 * takes it in. A paused tray waits for Resume.
 */
export function PendingTray(props: { ctx: Ctx; chat: ChatState }) {
  const { ctx, chat } = props;
  const offered = appMentions(ctx);
  const editing = signal<PendingMessage | null>(null);
  const text = signal('');
  /** The Apps the text mentions; one the user edits is plain text again. */
  const mentions = signal<readonly ComposerMention[]>([]);
  /** Those it had: they keep the slugs they were written with. */
  const written = signal<readonly AppMention[]>([]);
  /** Why the last save failed, said in the dialog the user is in. */
  const failed = signal<unknown>(null);
  /** Says a failure where the user will see it: in the dialog while it is
   * open on the message, else above the composer. */
  const fail = (message: PendingMessage, error: unknown) => {
    if (untracked(editing) === message) failed.set(error);
    else chat.report(() => t('chat.pending.failed'), error);
  };
  const startEdit = (message: PendingMessage) => {
    const read = readParts(message.content);
    written.set(read.mentions);
    text.set(read.text);
    mentions.set(read.mentions);
    failed.set(null);
    editing.set(message);
  };
  /** Nothing the instance would take: no words, or only mentions, and no
   * file. */
  const empty = computed(() => {
    const message = editing();
    return (
      (message?.images ?? 0) + (message?.files.length ?? 0) === 0 &&
      (!text().trim() || onlyMentions(text(), mentions()))
    );
  });
  const save = () => {
    const message = untracked(editing);
    if (!message || untracked(empty)) return;
    failed.set(null);
    const next = trimMentioned(untracked(text), untracked(mentions));
    const change = {
      text: next.text,
      mentions: ctx.mentionApps.withSlugs(next.mentions, untracked(written)),
    };
    chat.editPending(message, change).then(
      (saved) => {
        // Another change to the tray was on its way: the dialog stays open
        // with the text, to save again.
        if (saved && untracked(editing) === message) editing.set(null);
      },
      (error) => fail(message, error),
    );
  };
  // A message the run took in while it was being edited can change no more.
  const stillEditable = () => {
    const message = editing();
    return (
      message !== null &&
      chat
        .pending()
        .messages.some(
          (entry) => entry.id === message.id && entry.status === 'pending',
        )
    );
  };
  // Its edit ends with it, so the dialog does not open again by itself when
  // the instance hands the message back. A failure the dialog said goes on
  // being said above the composer (most often the run taking the message
  // is why the save failed).
  effect(() => {
    if (!editing() || stillEditable()) return;
    const error = untracked(failed);
    failed.set(null);
    editing.set(null);
    if (error !== null) chat.report(() => t('chat.pending.failed'), error);
  });
  return (
    <If when={chat.pending().messages.length > 0}>
      <Stack gap="sm">
        <If when={chat.pending().paused}>
          <Stack gap="xs" align="start">
            <Text size="sm" tone="muted">
              {t('chat.pending.paused')}
            </Text>
            <Button
              label={t('chat.pending.resume')}
              icon={IconPlayerPlay}
              size="sm"
              kind="tint"
              disabled={chat.trayBusy()}
              onPress={() => {
                chat.resumePending().catch((error) => {
                  chat.report(() => t('chat.pending.failed'), error);
                });
              }}
            />
          </Stack>
        </If>
        {/* A long tray scrolls, so the composer below stays in reach. */}
        <Scroll
          class="max-h-48 grow-0 self-stretch"
          keyboardShouldPersistTaps="handled"
        >
          <Stack gap="sm">
            <Each of={chat.pending().messages} key={(message) => message.id}>
              {(message) => (
                <PendingRow chat={chat} message={message} onEdit={startEdit} />
              )}
            </Each>
          </Stack>
        </Scroll>
        <Dialog
          open={stillEditable()}
          onOpenChange={(open) => {
            if (!open) editing.set(null);
          }}
          title={t('chat.pending.editTitle')}
          actions={
            <Button
              label={t('agent.save')}
              kind="primary"
              loading={chat.trayBusy()}
              disabled={empty()}
              onPress={save}
            />
          }
        >
          <MentionField
            label={t('chat.pending.editField')}
            value={text()}
            onChange={(value) => text.set(value)}
            mentions={{
              ...offered(),
              // `save` knows of the message's files.
              needsText: false,
              value: mentions(),
              onChange: (next) => mentions.set(next),
            }}
            onSubmit={save}
            maxLength={MAX_MESSAGE}
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the user asked to edit it
            autoFocus
          />
          <If when={failed() !== null}>
            <Text size="sm" tone="danger" selectable>
              {chatErrorText(failed())}
            </Text>
          </If>
        </Dialog>
      </Stack>
    </If>
  );
}

const LEVEL_LABEL: Record<ThinkingLevel, () => string> = {
  off: () => t('chat.level.off'),
  minimal: () => t('chat.level.minimal'),
  low: () => t('chat.level.low'),
  medium: () => t('chat.level.medium'),
  high: () => t('chat.level.high'),
  xhigh: () => t('chat.level.xhigh'),
  max: () => t('chat.level.max'),
};

/**
 * The model the next message uses and how long it thinks, in the composer:
 * the chat's own until the user picks others, which new chats on this device
 * start with too.
 */
export function ModelMenu(props: {
  ctx: Ctx;
  chat: Pick<ChatState, 'model' | 'pick' | 'report'>;
}) {
  const { ctx, chat } = props;
  const desk = DeskModeContext();
  const search = signal('');
  void ctx.models.load().catch(() => undefined);
  const current = computed(() => {
    const chosen = chat.model();
    const catalog = ctx.models.catalog();
    const shown = chosen ?? catalog?.defaultModel ?? null;
    const known = catalog?.models.find((model) => sameModel(model, shown));
    return { shown, known, level: levelOf(known, shown?.thinkingLevel) };
  });
  const name = () => {
    const { shown, known } = current();
    return known?.name ?? shown?.modelId ?? t('chat.model');
  };
  const thinking = () => {
    const { level } = current();
    return level ? LEVEL_LABEL[level]() : undefined;
  };
  // The web and the phones set the level apart by its colour, the desktop
  // clients by a dot.
  const web = platform.os === 'web' || deskPhone;
  const label = () => {
    const level = thinking();
    return level && !web
      ? t('chat.modelWithLevel', { model: name(), level })
      : name();
  };
  // Built from the catalog and the choice alone: a reply streaming in leaves
  // an open menu in place.
  const items = computed((): MenuEntry[] => {
    const models: readonly ModelChoice[] = searchModels(
      ctx.models.catalog()?.models ?? [],
      search(),
    );
    const { shown, known, level } = current();
    const entries: MenuEntry[] = [];
    if (desk()) {
      // By provider, each model with the levels it offers.
      let provider: string | null = null;
      for (const model of models) {
        if (model.providerId !== provider) {
          provider = model.providerId;
          entries.push({ heading: model.providerName });
        }
        const inUse = sameModel(model, shown);
        const pick = (thinkingLevel: ThinkingLevel | undefined) =>
          chat.pick({
            providerId: model.providerId,
            modelId: model.modelId,
            thinkingLevel,
          });
        entries.push(
          model.thinkingLevels.length > 0
            ? {
                label: model.name,
                checked: inUse,
                items: [
                  { heading: t('web.agent.model.thinking') },
                  ...model.thinkingLevels.map((choice) => ({
                    label: LEVEL_LABEL[choice](),
                    note:
                      choice === model.defaultThinkingLevel &&
                      !(inUse && choice === level)
                        ? t('web.agent.model.defaultLevel')
                        : undefined,
                    checked: inUse && choice === level,
                    onSelect: () => pick(choice),
                  })),
                ],
              }
            : {
                label: model.name,
                checked: inUse,
                onSelect: () => pick(model.defaultThinkingLevel ?? undefined),
              },
        );
      }
      if (models.length === 0)
        entries.push({ heading: t('web.agent.model.noMatch') });
      return entries;
    }
    // A search is for a model: the level of the one in use steps aside.
    if (known && level && !search().trim())
      entries.push(
        {
          label: t('chat.thinkingLevel'),
          note: LEVEL_LABEL[level](),
          items: known.thinkingLevels.map((choice) => ({
            label: LEVEL_LABEL[choice](),
            note:
              choice === known.defaultThinkingLevel
                ? t('chat.levelDefault')
                : undefined,
            checked: choice === level,
            onSelect: () =>
              chat.pick({
                providerId: known.providerId,
                modelId: known.modelId,
                thinkingLevel: choice,
              }),
          })),
        },
        'separator',
      );
    models.forEach((model, index) => {
      if (index > 0 && models[index - 1].providerId !== model.providerId)
        entries.push('separator');
      entries.push({
        label: t('chat.modelChoice', {
          provider: model.providerName,
          model: model.name,
        }),
        checked: sameModel(model, shown),
        onSelect: () =>
          // The model in use keeps its level; another starts with its own
          // default, as on the Web.
          chat.pick({
            providerId: model.providerId,
            modelId: model.modelId,
            thinkingLevel:
              (sameModel(model, shown) ? level : model.defaultThinkingLevel) ??
              undefined,
          }),
      });
    });
    if (models.length === 0)
      entries.push({
        label: t('chat.noModelMatches'),
        disabled: true,
        onSelect: () => undefined,
      });
    return entries;
  });
  const manage = computed((): MenuEntry[] => [
    'separator',
    {
      label: t('chat.manageModels'),
      icon: IconSettings,
      onSelect: () => {
        ctx
          .openUrl(`${ctx.instance.origin}/settings/providers`)
          .catch((error) => chat.report(null, error));
      },
    },
  ]);
  return (
    <If when={(ctx.models.catalog()?.models.length ?? 0) > 0}>
      <Menu
        trigger="button"
        quiet
        icon={deskPhone ? IconCpu : undefined}
        label={label()}
        detail={web ? thinking() : undefined}
        items={items()}
        search={{
          label: t('chat.searchModels'),
          value: search(),
          onChange: (value) => search.set(value),
        }}
        footer={manage()}
      />
    </If>
  );
}

/** The chat's latest failure, above the composer, until it is dismissed
 * or the next message goes. */
export function ChatProblem(props: { chat: Pick<ChatState, 'problem'> }) {
  const { chat } = props;
  return (
    <If when={chat.problem()}>
      {(problem) => (
        <Row gap="sm" align="start">
          <Stack gap="none" grow>
            <Text size="sm" tone="danger" weight="strong" selectable>
              {problem()().title}
            </Text>
            <If when={problem()().detail}>
              {(detail) => (
                <Text size="sm" tone="danger" selectable>
                  {detail()}
                </Text>
              )}
            </If>
          </Stack>
          <IconButton
            icon={IconX}
            label={t('chat.problemDismiss')}
            size="sm"
            onPress={() => chat.problem.set(null)}
          />
        </Row>
      )}
    </If>
  );
}
