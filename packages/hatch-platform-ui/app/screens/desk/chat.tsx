/** The parts of a chat that a window on a desk shows its own way. */
import { Image, Text, View, effect, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Badge,
  Button,
  Each,
  Icon,
  IconAlertTriangle,
  IconButton,
  IconDots,
  IconExternalLink,
  IconFile,
  IconPencil,
  IconPlayerPause,
  IconSend,
  IconSettings,
  IconX,
  If,
  Toast,
  Tooltip,
} from '@hatch/ui';
import type { ComposerMention } from '@hatch/ui';
import {
  MentionField,
  Spinner,
  TriggerMenu,
  onlyMentions,
  trimMentioned,
} from '@hatch/ui/surfaces';
import type { AppSummary, AppTarget } from '../../core/apps';
import { readParts } from '../../core/mentions';
import type { NoticeKind } from '../../core/transcript';
import type { PendingMessage, RetryState } from '../../core/types';
import { appMentions, retryParts } from '../chat-parts';
import { chatTitle } from '../chat-row';
import type { ChatState } from '../chat-state';
import { chatErrorText } from '../context';
import type { Ctx } from '../context';
import { sameModel } from '../models-state';
import { SmallButton } from './kit';
import { Words } from './parts';

const canOpen = (app: AppSummary) => app.live && app.hasPage;

const manage = (ctx: Ctx, app: AppSummary) =>
  void ctx
    .openUrl(
      `${ctx.instance.origin}/app/${encodeURIComponent(app.slug)}/manage`,
    )
    .catch((error) => Toast.error(chatErrorText(error)));

/** What a chat is called and what it runs with, and the way to the App it
 * worked on. */
export function ChatHead(props: {
  ctx: Ctx;
  chat: ChatState;
  openApp: (target: AppTarget) => void;
}) {
  const { ctx, chat } = props;
  const apps = () => {
    const ids = chat.detail()?.appIds ?? [];
    return (ctx.mentionApps.apps() ?? [])
      .filter((app) => ids.includes(app.id))
      .toSorted((a, b) => a.name.localeCompare(b.name));
  };
  const facts = () => {
    const detail = chat.detail();
    const model =
      detail?.modelId &&
      (ctx.models.catalog()?.models.find((one) =>
        sameModel(one, {
          providerId: detail.providerId ?? '',
          modelId: detail.modelId ?? '',
        }),
      )?.name ??
        detail.modelId);
    return [model, detail?.runnerId].filter(Boolean).join(' · ');
  };
  const only = () => {
    const [app, another] = apps();
    return app && !another ? app : null;
  };
  return (
    <View class="min-h-12 flex-row items-center gap-3 self-stretch border-b border-hairline py-2 pl-5 pr-3">
      <View class="min-w-0 flex-1 flex-row items-center gap-3">
        <Text
          // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
          role="header"
          accessibilityLevel={2}
          class="min-w-0 shrink truncate text-body font-heading text-foreground"
        >
          {chat.detail()
            ? chatTitle(chat.detail()?.title ?? '')
            : t('web.agent.chat.untitled')}
        </Text>
        <If when={facts()}>
          {(text) => (
            <Text class="max-w-[45%] shrink-0 truncate text-caption text-muted-foreground">
              {text()}
            </Text>
          )}
        </If>
      </View>
      <If when={only()}>
        {(app) => (
          // An App that never went live has no card with a way to manage it.
          <If
            when={canOpen(app())}
            else={
              <SmallButton
                plain
                icon={IconSettings}
                label={t('web.deployment.manageName', { name: app().name })}
                name={t('web.deployment.manageName', { name: app().name })}
                onPress={() => manage(ctx, untracked(app))}
              />
            }
          >
            <SmallButton
              plain
              icon={IconExternalLink}
              label={t('web.agent.header.openApp', { name: app().name })}
              name={t('web.agent.header.openApp', { name: app().name })}
              onPress={() => {
                const { id, slug } = untracked(app);
                props.openApp({ appId: id, slug, route: '' });
              }}
            />
          </If>
        )}
      </If>
    </View>
  );
}

/** The platform's own words on a run that ended, as the instance keeps them:
 * those of a model's provider show as they came. */
function failureText(detail: string | null): string {
  const text = detail?.trim();
  switch (text) {
    case undefined:
    case '':
      return t('web.agent.error.unknown');
    case 'Agent run was interrupted because its Agent Runner stayed disconnected past the lease window.':
      return t('web.agent.error.platform.leaseExpired');
    case 'Agent run was interrupted because the Agent Runner restarted.':
      return t('web.agent.error.platform.runnerRestarted');
    case 'Agent run was interrupted because its Agent Runner went away.':
      return t('web.agent.error.platform.runnerGone');
    case 'Agent run was interrupted.':
      return t('web.agent.error.platform.interrupted');
    case 'Agent run is no longer active (its runner went away).':
      return t('web.agent.error.platform.noLongerActive');
    case 'Agent run failed.':
      return t('web.agent.error.platform.failed');
    default:
      return text;
  }
}

/** Why a reply is not whole, with what can be done about it. */
export function ReplyNotice(props: {
  chat: ChatState;
  notice: Exclude<NoticeKind, 'reconnecting'>;
  detail: string | null;
  retry: RetryState | null;
}) {
  const failed = () => props.notice === 'failed';
  const text = () => {
    switch (props.notice) {
      case 'failed':
        return failureText(props.detail);
      case 'cut_short':
        return t('web.agent.endedEarly.length');
      case 'ended_before_tools':
        return t('web.agent.endedEarly.toolUse');
      case 'ended_early':
        return t('web.agent.endedEarly.stopped');
    }
  };
  const words = (when?: JSX.Element) => (
    <View class="min-w-0 flex-1" style={{ flexBasis: 240 }}>
      <Text class="text-body font-label text-foreground">
        {failed()
          ? t('web.agent.error.title')
          : t('web.agent.endedEarly.title')}
      </Text>
      <Text
        class="text-control-sm text-muted-foreground"
        style={{ userSelect: 'text' }}
      >
        {text()}
      </Text>
      {when}
    </View>
  );
  return (
    <View
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no fieldset; the role is its group.
      role="group"
      class="flex-row items-start gap-3 self-stretch rounded-(--radius-lg) border border-hairline px-3.5 py-3"
    >
      <View
        class={`mt-0.75 size-8 items-center justify-center rounded-(--radius-sm) ${failed() ? 'bg-danger-tint' : 'bg-warning-tint'}`}
      >
        <Icon
          icon={IconAlertTriangle}
          size="md"
          tone={failed() ? 'danger' : 'warning'}
        />
      </View>
      <If when={props.retry} else={words()}>
        {(retry) => {
          const { when, buttons } = retryParts({ chat: props.chat, retry });
          // Under the words where both do not fit in a row.
          return (
            <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-x-3 gap-y-2">
              {words(when)}
              {buttons}
            </View>
          );
        }}
      </If>
    </View>
  );
}

/** The Apps a reply deployed. */
export function DeployedApps(props: {
  ctx: Ctx;
  apps: readonly string[];
  openApp: (target: AppTarget) => void;
}) {
  const { ctx } = props;
  const { mentionApps } = ctx;
  const rows = () => {
    const known = mentionApps.apps();
    if (!known) return [];
    const seen = new Map<string, { name: string; app: AppSummary | null }>();
    for (const named of props.apps) {
      const app =
        known.find(({ id, slug }) => id === named || slug === named) ?? null;
      const key = app?.id ?? named;
      if (!seen.has(key)) seen.set(key, { name: app?.name ?? named, app });
    }
    return [...seen].map(([key, row]) => ({ key, ...row }));
  };
  return (
    <If when={rows().length > 0}>
      <View
        class="self-stretch overflow-hidden rounded-(--radius-lg) border border-hairline bg-card"
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no section element; the role is its landmark.
        role="region"
        accessibilityLabel={
          rows().length > 1
            ? t('web.deployment.deployedApps')
            : t('web.deployment.deployedApp')
        }
      >
        <Each of={rows()} key={(row) => row.key}>
          {(row) => (
            <View class="min-w-0 flex-row items-center gap-3 border-t border-hairline px-3.5 py-3 first:border-t-0">
              <Avatar
                name={row().name}
                colorKey={row().key}
                shape="tile"
                size="lg"
                src={
                  (row().app?.iconPath &&
                    mentionApps.icons()[row().app?.iconPath ?? '']) ||
                  undefined
                }
              />
              <View class="min-w-0 flex-1">
                <Text class="truncate text-body font-heading text-foreground">
                  {row().name}
                </Text>
                <If
                  when={row().app}
                  else={
                    <Words size="xs" tone="muted">
                      {t('web.deployment.noLongerAvailable')}
                    </Words>
                  }
                >
                  {(app) => (
                    <Text class="truncate text-caption text-muted-foreground">
                      <Text class="font-label text-success-strong">
                        {t('web.deployment.deployed')}
                      </Text>
                      {` · ${app().slug}`}
                    </Text>
                  )}
                </If>
              </View>
              <If
                when={row().app}
                else={
                  <Words size="xs" tone="muted">
                    {t('web.deployment.unavailable')}
                  </Words>
                }
              >
                {(app) => (
                  <If
                    when={canOpen(app())}
                    else={
                      <SmallButton
                        icon={IconSettings}
                        label={t('web.common.manage')}
                        name={t('web.deployment.manageName', {
                          name: app().name,
                        })}
                        onPress={() => manage(ctx, untracked(app))}
                      />
                    }
                  >
                    <Button
                      size="sm"
                      kind="tint"
                      icon={IconExternalLink}
                      label={t('web.common.open')}
                      onPress={() => {
                        const { id, slug } = untracked(app);
                        props.openApp({ appId: id, slug, route: '' });
                      }}
                    />
                    <TriggerMenu
                      trigger={
                        <View
                          class="size-7 items-center justify-center rounded-(--radius-sm) hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring"
                          accessibilityLabel={t('web.deployment.moreActions', {
                            name: app().name,
                          })}
                        >
                          <Icon icon={IconDots} size="sm" tone="muted" />
                        </View>
                      }
                      items={[
                        {
                          label: t('web.deployment.manageApp'),
                          icon: IconSettings,
                          onSelect: () => manage(ctx, untracked(app)),
                        },
                      ]}
                    />
                  </If>
                )}
              </If>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}

/** Messages sent while the Agent works, in send order, in a tray on the
 * composer's upper edge (the margin takes back the space over it). */
export function WaitingMessages(props: { ctx: Ctx; chat: ChatState }) {
  const { chat } = props;
  const resume = () =>
    void chat
      .resumePending()
      .catch((error) =>
        Toast.error(t('web.agent.pending.resumeFailed'), chatErrorText(error)),
      );
  return (
    <If when={chat.pending().messages.length > 0}>
      <View
        class="-mb-1 mx-3.5 gap-2 self-stretch rounded-t-(--radius-lg) border border-b-0 border-composer-border bg-muted px-3 py-2"
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no section element; the role is its landmark.
        role="region"
        accessibilityLabel={t('web.agent.pending.label')}
      >
        <If when={chat.pending().paused}>
          <View class="flex-row items-center justify-between gap-2.5">
            <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
              <Icon icon={IconPlayerPause} size="sm" />
              <Words size="xs">{t('web.agent.pending.paused')}</Words>
            </View>
            <SmallButton
              label={t('web.agent.pending.resume')}
              name={t('web.agent.pending.resume')}
              disabled={chat.trayBusy()}
              onPress={resume}
            />
          </View>
        </If>
        <Each of={chat.pending().messages} key={(message) => message.id}>
          {(message) => (
            <WaitingMessage ctx={props.ctx} chat={chat} message={message} />
          )}
        </Each>
      </View>
    </If>
  );
}

function WaitingMessage(props: {
  ctx: Ctx;
  chat: ChatState;
  message: () => PendingMessage;
}) {
  const { chat, message } = props;
  const editing = signal(false);
  const editable = () => message().status === 'pending';
  // A run that takes the message in ends the edit: it can change no more.
  effect(() => {
    if (!editable()) editing.set(false);
  });
  const files = () => message().images + message().files.length;
  const change = (run: () => Promise<unknown>, failed: () => string) =>
    void run().catch((error) => Toast.error(failed(), chatErrorText(error)));
  const steers = () => message().mode === 'steer';
  const badge = () => (
    <Badge
      label={
        steers()
          ? t('web.agent.pending.mode.steer')
          : t('web.agent.pending.mode.queue')
      }
      tone={steers() ? 'accent' : 'neutral'}
    />
  );
  return (
    <View class="flex-row items-start gap-2.5">
      <If
        when={editable()}
        else={
          <Tooltip
            label={
              steers()
                ? t('web.agent.pending.mode.steerHint')
                : t('web.agent.pending.mode.queueHint')
            }
          >
            {badge()}
          </Tooltip>
        }
      >
        <Tooltip
          label={
            steers()
              ? t('web.agent.pending.mode.steerSwitchHint')
              : t('web.agent.pending.mode.queueSwitchHint')
          }
        >
          <BaseButton
            class="rounded-full focus-visible:outline-2 focus-visible:outline-ring"
            accessibilityLabel={
              steers()
                ? t('web.agent.pending.mode.steerSwitchLabel')
                : t('web.agent.pending.mode.queueSwitchLabel')
            }
            disabled={chat.trayBusy()}
            onPress={() =>
              change(
                () =>
                  chat.setPendingMode(
                    untracked(message),
                    untracked(steers) ? 'queue' : 'steer',
                  ),
                () => t('web.agent.pending.switchFailed'),
              )
            }
          >
            {badge()}
          </BaseButton>
        </Tooltip>
      </If>
      <If
        when={editing() && editable()}
        else={
          <>
            <View class="min-w-0 flex-1">
              <Text class="line-clamp-2 text-body text-foreground">
                {message().text ||
                  (files() > 0 ? t('web.agent.pending.attachmentsOnly') : '')}
              </Text>
              <If when={files() > 0}>
                <Words size="xs" tone="muted">
                  {files() === 1
                    ? t('web.agent.pending.attachments.one', { count: 1 })
                    : t('web.agent.pending.attachments.other', {
                        count: files(),
                      })}
                </Words>
              </If>
            </View>
            <If
              when={editable()}
              else={
                <View class="flex-row items-center gap-1.5">
                  <Spinner size="sm" color="muted-foreground" />
                  <Words size="xs" tone="muted">
                    {t('web.agent.pending.sending')}
                  </Words>
                </View>
              }
            >
              <View class="-my-1 flex-row gap-0.5">
                <IconButton
                  size="sm"
                  icon={IconPencil}
                  label={t('web.agent.pending.editLabel')}
                  disabled={
                    chat.trayBusy() || !readParts(message().content).complete
                  }
                  onPress={() => editing.set(true)}
                />
                <IconButton
                  size="sm"
                  icon={IconSend}
                  label={t('web.agent.pending.sendNowHint')}
                  disabled={chat.trayBusy()}
                  onPress={() =>
                    change(
                      () => chat.sendPendingNow(untracked(message)),
                      () => t('web.agent.pending.sendNowFailed'),
                    )
                  }
                />
                <IconButton
                  size="sm"
                  icon={IconX}
                  label={t('web.agent.pending.cancelLabel')}
                  disabled={chat.trayBusy()}
                  onPress={() =>
                    change(
                      () => chat.cancelPending(untracked(message)),
                      () => t('web.agent.pending.cancelFailed'),
                    )
                  }
                />
              </View>
            </If>
          </>
        }
      >
        <WaitingEdit
          ctx={props.ctx}
          chat={chat}
          message={untracked(message)}
          onClose={() => editing.set(false)}
        />
      </If>
    </View>
  );
}

/** A waiting message while the user changes it, in its place. */
function WaitingEdit(props: {
  ctx: Ctx;
  chat: ChatState;
  message: PendingMessage;
  onClose: () => void;
}) {
  const { ctx, chat, message } = props;
  const offered = appMentions(ctx);
  const written = readParts(message.content);
  const text = signal(written.text);
  const mentions = signal<readonly ComposerMention[]>(written.mentions);
  const pictures = signal(message.pictures);
  const files = signal(
    message.fileIds.map((id, index) => ({ id, name: message.files[index] })),
  );
  const empty = () =>
    pictures().length + files().length === 0 &&
    (!text().trim() || onlyMentions(text(), mentions()));
  const save = () => {
    if (untracked(empty) || untracked(chat.trayBusy)) return;
    const next = trimMentioned(untracked(text), untracked(mentions));
    chat
      .editPending(message, {
        text: next.text,
        mentions: ctx.mentionApps.withSlugs(next.mentions, written.mentions),
        ...(untracked(pictures).length < message.pictures.length
          ? { images: untracked(pictures) }
          : {}),
        ...(untracked(files).length < message.fileIds.length
          ? { attachmentIds: untracked(files).map(({ id }) => id) }
          : {}),
      })
      .then(
        (saved) => {
          if (saved) props.onClose();
        },
        (error) =>
          Toast.error(t('web.agent.pending.saveFailed'), chatErrorText(error)),
      );
  };
  return (
    <View class="min-w-0 flex-1 gap-2">
      <If when={pictures().length + files().length > 0}>
        <View class="flex-row flex-wrap items-center gap-1.5">
          <Each of={pictures()} key={(one) => one}>
            {(one) => (
              <View class="flex-row items-start">
                <Image
                  src={['data:', one().mimeType, ';base64,', one().data].join(
                    '',
                  )}
                  class="size-14 rounded-(--radius-md) object-cover"
                />
                <IconButton
                  size="sm"
                  icon={IconX}
                  label={t('web.agent.pending.removeImage')}
                  onPress={() =>
                    pictures.set(
                      untracked(pictures).filter(
                        (other) => other !== untracked(one),
                      ),
                    )
                  }
                />
              </View>
            )}
          </Each>
          <Each of={files()} key={(file) => file.id}>
            {(file) => (
              <View class="flex-row items-center gap-1 rounded-(--radius-md) border border-hairline bg-card pl-2">
                <Icon icon={IconFile} size="sm" />
                <Text class="max-w-35 truncate text-caption text-foreground">
                  {file().name}
                </Text>
                <IconButton
                  size="sm"
                  icon={IconX}
                  label={t('web.agent.composer.removeFile', {
                    name: file().name,
                  })}
                  onPress={() =>
                    files.set(
                      untracked(files).filter(
                        ({ id }) => id !== untracked(file).id,
                      ),
                    )
                  }
                />
              </View>
            )}
          </Each>
        </View>
      </If>
      <MentionField
        label={t('web.agent.pending.editLabel')}
        value={text()}
        onChange={(value) => text.set(value)}
        mentions={{
          ...offered(),
          needsText: false,
          value: mentions(),
          onChange: (next) => mentions.set(next),
        }}
        onSubmit={save}
        disabled={chat.trayBusy()}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the user asked to edit it
        autoFocus
      />
      <View class="flex-row justify-end gap-2.5">
        <Button
          size="sm"
          kind="subtle"
          label={t('web.agent.pending.discard')}
          onPress={props.onClose}
        />
        <Button
          size="sm"
          kind="primary"
          label={t('web.common.save')}
          loading={chat.trayBusy()}
          disabled={empty()}
          onPress={save}
        />
      </View>
    </View>
  );
}
