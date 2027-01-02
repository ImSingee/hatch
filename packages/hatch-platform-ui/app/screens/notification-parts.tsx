/**
 * What the Notifications screens share: a notification's content as the
 * Web and the phone draw it (`ContentTree` for Markdown and cards, its
 * title and text otherwise), its answer, and the words for its states, in
 * the user's language.
 */
import { Text as BaseText, View, locale, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import { Card, Each, Heading, Stack, Text, memo } from '@hatch/ui';
import { deskPhone } from '@hatch/ui/surfaces';
import type { BadgeProps } from '@hatch/ui';
import * as CardUi from '@hatch/ui/card';
import type { CardLabels } from '@hatch/ui/card';
import type { NotificationAnswer } from '../core/notifications';
import {
  answeredCardHead,
  hasInlineInputs,
  notificationHeadline,
} from '../core/shared/content.gen';
import type {
  ContentNode,
  NotificationFormat,
} from '../core/shared/content.gen';
import { describeAnswers } from '../core/shared/reply.gen';
import type { ReplyAnswers, ReplyForm } from '../core/shared/reply.gen';

/** The card's own words in the user's language. */
export function cardLabels(): Partial<CardLabels> {
  return {
    submit: t('notifications.card.submit'),
    enterAnswer: t('notifications.card.enterAnswer'),
    chooseAnswer: t('notifications.card.chooseAnswer'),
    chooseExactly: (count) =>
      t('notifications.card.chooseExactly', { count: String(count) }),
    chooseBetween: (min, max) =>
      t('notifications.card.chooseBetween', {
        min: String(min),
        max: String(max),
      }),
    maxCharacters: (count) =>
      t('notifications.card.maxCharacters', { count: String(count) }),
    pickExactly: (count) =>
      t('notifications.card.pickExactly', { count: String(count) }),
    pickBetween: (min, max) =>
      t('notifications.card.pickBetween', {
        min: String(min),
        max: String(max),
      }),
    failed: t('notifications.card.failed'),
    invalidCard: t('notifications.card.invalidCard'),
  };
}

/** A time in the stream and the detail: its day and its time. Reading
 * `locale()` follows a language switch. */
export function notificationTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale(), {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

/** A time to the second, with its year: for the facts of a notification. */
export function exactTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

/** A time of day, for a notification under its day's divider. */
export function clockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale(), {
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

/** A day divider's words: today, yesterday, or the date. */
export function dayLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString())
    return t('notifications.today');
  if (date.toDateString() === yesterday.toDateString())
    return t('notifications.yesterday');
  return new Intl.DateTimeFormat(locale(), {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(date);
}

/** Where an answer was given; `''` for a place this UI does not know. */
export function viaText(via: string): string {
  switch (via) {
    case 'web':
      return t('notifications.via.web');
    case 'mobile':
      return t('notifications.via.mobile');
    case 'desktop':
      return t('notifications.via.desktop');
    case 'push':
      return t('notifications.via.push');
    case 'cli':
      return t('notifications.via.cli');
    default:
      return '';
  }
}

/** The answer in one line: who, what and where. */
export function answerText(reply: ReplyForm, answer: NotificationAnswer) {
  const value = describeAnswers(reply, answer.answers)
    .map((line) => line.value)
    .join(' · ');
  const via = viaText(answer.via);
  return via
    ? t('notifications.answeredVia', {
        name: answer.respondedByName,
        answer: value,
        via,
      })
    : t('notifications.answered', {
        name: answer.respondedByName,
        answer: value,
      });
}

/** A notification's overall delivery state. */
export function statusBadge(status: string): BadgeProps {
  switch (status) {
    case 'delivered':
      return { label: t('notifications.status.delivered'), tone: 'success' };
    case 'partial':
      return { label: t('notifications.status.partial'), tone: 'danger' };
    case 'failed':
      return { label: t('notifications.status.failed'), tone: 'danger' };
    case 'pending':
      return { label: t('notifications.status.pending'), tone: 'accent' };
    case 'unrouted':
      return { label: t('notifications.status.unrouted') };
    default:
      return { label: t('notifications.status.other') };
  }
}

/** A priority other than normal. */
export function priorityBadge(priority: number): BadgeProps | null {
  if (priority <= -2) return { label: t('notifications.priority.lowest') };
  if (priority === -1) return { label: t('notifications.priority.low') };
  if (priority >= 1)
    return { label: t('notifications.priority.high'), tone: 'warning' };
  return null;
}

/** One destination's delivery state. */
export function deliveryBadge(status: string): BadgeProps {
  switch (status) {
    case 'succeeded':
      return { label: t('notifications.delivery.succeeded'), tone: 'success' };
    case 'failed':
      return { label: t('notifications.delivery.failed'), tone: 'danger' };
    case 'in_progress':
      return { label: t('notifications.delivery.sending'), tone: 'accent' };
    case 'canceled':
      return { label: t('notifications.delivery.canceled') };
    default:
      return { label: t('notifications.delivery.waiting') };
  }
}

/** What kind of destination a delivery went to. */
export function destinationLabel(type: string): string {
  switch (type) {
    case 'device':
      return t('notifications.destination.device');
    case 'webhook':
      return t('notifications.destination.webhook');
    case 'app':
      return t('notifications.destination.app');
    case 'agent':
      return t('notifications.destination.agent');
    default:
      return t('notifications.destination.other');
  }
}

/** Whether the content asks its question itself, with inputs in the card,
 * rather than in a reply form below it. */
export function asksInline(
  content: ContentNode | null,
  reply: ReplyForm | null,
): boolean {
  return Boolean(content && reply && hasInlineInputs(content));
}

/** A card's answers kept outside it while it is not answered, shared by
 * every card that shows the same version and question. */
export type CardDraft = {
  /** The answers entered so far, or `null`. */
  draft: () => ReplyAnswers | null;
  onChange: (answers: ReplyAnswers) => void;
  /** How many changes the other cards made since this draft was taken: a
   * card is made again from the draft when it moves, so the stream's card
   * shows what was entered on the detail. */
  elsewhere: () => number;
};

/** What a notification's content and question are: a row showing them is
 * built again only when this changes (an edit, a new question, an answer
 * or a recall), so a draft survives reloads and delivery updates. */
export function contentKey(item: {
  id: string;
  revision: number;
  replyRound: number;
  respondedAt: string | null;
  recalledAt: string | null;
}): string {
  return [
    item.id,
    item.revision,
    item.replyRound,
    item.respondedAt ?? '',
    item.recalledAt ?? '',
  ].join(' ');
}

/** What sent it; `''` for the platform itself, whose name says it. */
export function sourceTypeLabel(type: string): string {
  switch (type) {
    case 'app':
      return t('notifications.destination.app');
    case 'channel':
      return t('notifications.sourceType.channel');
    case 'user':
      return t('notifications.sourceType.user');
    default:
      return '';
  }
}

/** A notification's kind: the sender's name for it, or Hatch's own for what
 * people and the platform send. */
export function kindName(item: {
  sourceType: string;
  kind: string;
  kindName: string;
}): string {
  if (item.sourceType === 'user' || item.sourceType === 'platform') {
    if (item.kind === 'message') return t('notifications.kind.message');
    if (item.kind === 'test') return t('notifications.kind.test');
  }
  return item.kindName || item.kind;
}

/** Who sent it, said once when the kind is named like its source. */
export function sourceLine(item: {
  sourceName: string;
  kindName: string;
}): string {
  return item.kindName && item.kindName !== item.sourceName
    ? `${item.sourceName} · ${item.kindName}`
    : item.sourceName;
}

/** What `NotificationBody` shows: a notification or a kept version. */
export type ShownContent = {
  format: NotificationFormat;
  title: string | null;
  body: string | null;
  summary: string | null;
  content: ContentNode | null;
  text: string | null;
  reply: ReplyForm | null;
};

/**
 * A notification's content: a card in its frame, a Markdown document on a
 * card, or its title and text. A card that asks its question inline takes
 * the answer here (`onSubmit`) or shows the one given (`answer`), with the
 * status the answer chose until the sender edits the card again.
 */
export function NotificationBody(props: {
  shown: ShownContent;
  answer: NotificationAnswer | null;
  editedAt: string | null;
  onSubmit?: (answers: ReplyAnswers) => Promise<void>;
  /** The answers left in the card when it was last shown, and where they
   * go as they change (`NotificationActions.draft`). */
  draft?: CardDraft;
  onLinkPress: (href: string) => void;
  /** The text can be selected and copied (the detail). */
  selectable?: boolean;
  /** The page that shows it has its title, on a phone. */
  titled?: boolean;
  /** What shows it has the frame. */
  bare?: boolean;
  /** On a phone's stream: a person's message, as a chat shows one. */
  bubble?: boolean;
}) {
  const shown = props.shown;
  const draft = props.draft;
  const tree = shown.format !== 'text' ? shown.content : null;
  if (tree) {
    const content = (
      <Drafted draft={draft}>
        {() => (
          <CardUi.ContentTree
            tree={tree}
            form={shown.reply}
            answers={props.answer?.answers ?? null}
            head={answeredCardHead({
              content: tree,
              answers: props.answer?.answers,
              respondedAt: props.answer?.respondedAt,
              editedAt: props.editedAt,
            })}
            labels={cardLabels()}
            onSubmit={props.onSubmit}
            draft={draft ? untracked(draft.draft) : undefined}
            onChange={draft?.onChange}
            onLinkPress={props.onLinkPress}
            bare={props.bare}
          />
        )}
      </Drafted>
    );
    return tree.type === 'Card' || props.bare ? (
      content
    ) : (
      <Card>{content}</Card>
    );
  }
  const text = shown.body ?? shown.text;
  if (deskPhone && props.titled && shown.title && text)
    return (
      <Card>
        <Text selectable={props.selectable}>{text}</Text>
      </Card>
    );
  const words = (
    <Stack gap="xs">
      <Heading level={4}>{notificationHeadline(shown)}</Heading>
      {text ? (
        <Text tone="muted" selectable={props.selectable}>
          {text}
        </Text>
      ) : null}
    </Stack>
  );
  if (deskPhone && props.bubble !== undefined)
    return (
      <View
        class={
          props.bubble
            ? 'gap-0.5 self-start rounded-(--radius-xl) rounded-bl-(--radius-xs) bg-muted px-3.5 py-2.5'
            : 'gap-1.5 self-stretch rounded-(--radius-xl) bg-card p-4.5 shadow-card'
        }
      >
        <BaseText
          class={
            props.bubble
              ? 'text-body-lg font-body text-foreground'
              : 'text-ios-body font-heading text-foreground'
          }
        >
          {notificationHeadline(shown)}
        </BaseText>
        {text ? (
          <BaseText class="line-clamp-4 text-control font-body text-muted-foreground">
            {text}
          </BaseText>
        ) : null}
      </View>
    );
  return props.bare ? words : <Card>{words}</Card>;
}

/**
 * A card that takes a shared draft: made again from it when another card
 * changed it, as a card reads its draft only when it is made.
 */
export function Drafted(props: {
  draft: CardDraft | undefined;
  children: () => JSX.Element;
}) {
  const draft = props.draft;
  const render = props.children;
  const moved = memo(() => (draft ? draft.elsewhere() : 0));
  return <Each of={[moved()]}>{() => untracked(render)}</Each>;
}
