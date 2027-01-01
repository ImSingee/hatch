/** What the pages of notifications on a desk share: their badges, the words
 * of an answer, and the question one still asks. */
import { Text, View, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Each,
  Icon,
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconClock,
  IconDeviceMobile,
  IconHistory,
  IconMinus,
  IconPencil,
  IconSparkles,
  IconUser,
  IconX,
  If,
  Toast,
  Tooltip,
} from '@hatch/ui';
import {
  IconAppWindow,
  IconArrowBackUp,
  IconBroadcast,
  IconChevronsDown,
  IconMessageCheck,
  IconMessageQuestion,
  IconWebhook,
} from './icons';
import type { IconData } from '@hatch/ui';
import * as CardUi from '@hatch/ui/card';
import type {
  NotificationAnswer,
  NotificationSummary,
} from '../../core/notifications';
import {
  answerOf,
  describeAnswers,
  submitsWithButtons,
} from '../../core/shared/reply.gen';
import type { ReplyAnswers, ReplyForm } from '../../core/shared/reply.gen';
import { Drafted, cardLabels } from '../notification-parts';
import type { CardDraft } from '../notification-parts';
import type { NotificationActions } from '../Notifications';
import { Words } from './parts';

const MARK = {
  neutral: ['bg-surface-sunken', 'text-neutral-strong', 'muted'],
  accent: ['bg-primary-tint', 'text-primary-strong', 'accent'],
  warning: ['bg-warning-tint', 'text-warning-strong', 'warning'],
  danger: ['bg-danger-tint', 'text-danger-strong', 'danger'],
} as const;

/** A badge with the icon of what it says. */
export function Mark(props: {
  label: string;
  icon?: IconData;
  tone?: keyof typeof MARK;
  /** A frame in place of a fill. */
  outlined?: boolean;
}) {
  const look = () => MARK[props.tone ?? 'neutral'];
  return (
    <View
      class={`h-5.5 flex-row items-center gap-1 rounded-full px-2 ${props.outlined ? 'border border-control-border' : look()[0]}`}
    >
      {props.icon ? (
        <Icon icon={props.icon} size="xs" tone={look()[2]} />
      ) : null}
      <Text class={`text-caption font-heading ${look()[1]}`}>
        {props.label}
      </Text>
    </View>
  );
}

export const STATUSES = [
  'unrouted',
  'pending',
  'delivered',
  'partial',
  'failed',
] as const;

export function statusLabel(status: string): string {
  switch (status) {
    case 'pending':
      return t('web.notifications.status.pending');
    case 'delivered':
      return t('web.notifications.status.delivered');
    case 'partial':
      return t('web.notifications.status.partial');
    case 'failed':
      return t('web.notifications.status.failed');
    default:
      return t('web.notifications.status.unrouted');
  }
}

export function StatusMark(props: { status: string }) {
  const look = (): { icon: IconData; tone: keyof typeof MARK } => {
    switch (props.status) {
      case 'pending':
        return { icon: IconClock, tone: 'neutral' };
      case 'delivered':
        return { icon: IconCheck, tone: 'accent' };
      case 'partial':
        return { icon: IconX, tone: 'warning' };
      case 'failed':
        return { icon: IconX, tone: 'danger' };
      default:
        return { icon: IconMinus, tone: 'neutral' };
    }
  };
  return (
    <Mark
      label={statusLabel(props.status)}
      icon={look().icon}
      tone={look().tone}
    />
  );
}

/** How one destination's delivery went. */
export function DeliveryMark(props: { status: string }) {
  const look = (): {
    label: string;
    icon: IconData;
    tone?: keyof typeof MARK;
  } => {
    switch (props.status) {
      case 'in_progress':
        return {
          label: t('web.notifications.delivery.inProgress'),
          icon: IconClock,
          tone: 'accent',
        };
      case 'succeeded':
        return {
          label: t('web.notifications.delivery.succeeded'),
          icon: IconCheck,
          tone: 'accent',
        };
      case 'failed':
        return {
          label: t('web.notifications.delivery.failed'),
          icon: IconX,
          tone: 'danger',
        };
      case 'canceled':
        return {
          label: t('web.notifications.delivery.canceled'),
          icon: IconMinus,
        };
      default:
        return {
          label: t('web.notifications.delivery.pending'),
          icon: IconClock,
        };
    }
  };
  return <Mark {...look()} />;
}

type Stated = Pick<
  NotificationSummary,
  'editedAt' | 'recalledAt' | 'reply' | 'respondedAt'
>;

/** Edited or recalled. */
export function RevisionMark(props: { item: Stated }) {
  return (
    <If when={props.item.recalledAt || props.item.editedAt}>
      <Mark
        outlined
        icon={props.item.recalledAt ? IconArrowBackUp : IconPencil}
        label={
          props.item.recalledAt
            ? t('web.notifications.badge.recalled')
            : t('web.notifications.badge.edited')
        }
      />
    </If>
  );
}

/** Whether its question still waits for the answer. */
export function ReplyMark(props: { item: Stated }) {
  const { item } = props;
  return (
    <If when={item.reply && (props.item.respondedAt || !props.item.recalledAt)}>
      {() =>
        props.item.respondedAt ? (
          <Mark
            outlined
            tone="accent"
            icon={IconMessageCheck}
            label={t('web.notifications.badge.answered')}
          />
        ) : (
          <Mark
            tone="warning"
            icon={IconMessageQuestion}
            label={t('web.notifications.badge.awaiting')}
          />
        )
      }
    </If>
  );
}

/** Markdown or a card. */
export function FormatMark(props: { format: string }) {
  return (
    <If when={props.format !== 'text'}>
      <Mark
        outlined
        label={
          props.format === 'card'
            ? t('web.notifications.format.card')
            : t('web.notifications.format.markdown')
        }
      />
    </If>
  );
}

/** A priority other than normal, with what it does for the pointer. */
export function PriorityMark(props: { priority: number }) {
  const look = (): {
    label: string;
    about: string;
    icon: IconData;
    tone?: keyof typeof MARK;
  } | null => {
    switch (props.priority) {
      case -2:
        return {
          label: t('web.notifications.priority.lowest.text'),
          about: t('web.notifications.priority.lowest.description'),
          icon: IconChevronsDown,
        };
      case -1:
        return {
          label: t('web.notifications.priority.low.text'),
          about: t('web.notifications.priority.low.description'),
          icon: IconArrowDown,
        };
      case 1:
        return {
          label: t('web.notifications.priority.high.text'),
          about: t('web.notifications.priority.high.description'),
          icon: IconArrowUp,
          tone: 'accent',
        };
      default:
        return null;
    }
  };
  return (
    <If when={look()}>
      {(mark) => (
        <Tooltip label={mark().about}>
          <Mark
            outlined
            label={mark().label}
            icon={mark().icon}
            tone={mark().tone}
          />
        </Tooltip>
      )}
    </If>
  );
}

/** "High (1) · time-sensitive on phones". */
export function priorityText(priority: number): string {
  switch (priority) {
    case -2:
      return t('web.notifications.priority.lowest.full');
    case -1:
      return t('web.notifications.priority.low.full');
    case 0:
      return t('web.notifications.priority.normal.full');
    case 1:
      return t('web.notifications.priority.high.full');
    default:
      return String(priority);
  }
}

export function sourceIcon(type: string): IconData {
  switch (type) {
    case 'app':
      return IconAppWindow;
    case 'channel':
      return IconBroadcast;
    case 'user':
      return IconUser;
    default:
      return IconSparkles;
  }
}

/** The icon and the name of a kind of destination. */
export function destinationKind(type: string): {
  icon: IconData;
  label: string;
} {
  switch (type) {
    case 'agent':
      return {
        icon: IconSparkles,
        label: t('web.notifications.destinationType.agent'),
      };
    case 'device':
      return {
        icon: IconDeviceMobile,
        label: t('web.notifications.destinationType.device'),
      };
    case 'webhook':
      return {
        icon: IconWebhook,
        label: t('web.notifications.destinationType.webhook'),
      };
    default:
      return {
        icon: IconAppWindow,
        label: t('web.notifications.destinationType.app'),
      };
  }
}

const viaWords = (via: string): string => {
  switch (via) {
    case 'mobile':
      return t('web.notifications.timeline.via.mobile');
    case 'desktop':
      return t('web.notifications.timeline.via.desktop');
    case 'push':
      return t('web.notifications.timeline.via.push');
    case 'cli':
      return t('web.notifications.timeline.via.cli');
    default:
      return t('web.notifications.timeline.via.web');
  }
};

/** Who answered what, and where, in a sentence. */
export function answeredText(
  reply: ReplyForm,
  answer: NotificationAnswer,
  /** The user reading it: their own answer says so. */
  reader?: string,
): string {
  const words = describeAnswers(reply, answer.answers)
    .map((line) => line.value)
    .join(' · ');
  const via = viaWords(answer.via);
  return reader && answer.respondedByUserId === reader
    ? t('web.notifications.timeline.answeredYou', { answer: words, via })
    : t('web.notifications.timeline.answeredBy', {
        name: answer.respondedByName,
        answer: words,
        via,
      });
}

/** Sends an answer as the web does: one that a button sends at once is asked
 * about first, as it cannot be taken back. */
export function asksFirst(
  reply: ReplyForm | null,
  submit: (answers: ReplyAnswers) => Promise<void>,
): (answers: ReplyAnswers) => Promise<void> {
  return async (answers) => {
    const field =
      reply && submitsWithButtons(reply) ? reply.fields.at(-1) : undefined;
    if (field && field.type !== 'text') {
      const picked = answerOf(answers, field.id);
      const confirmed = await AlertDialog.confirm({
        title: field.label || t('web.notifications.reply.confirmTitle'),
        description: t('web.notifications.reply.confirmAnswer', {
          answer:
            field.options.find(({ id }) => id === picked)?.label ??
            String(picked),
        }),
        confirmLabel: t('web.notifications.reply.send'),
        cancelLabel: t('web.common.cancel'),
      });
      if (!confirmed) return;
    }
    await submit(answers);
    Toast.success(t('web.notifications.reply.sent'));
  };
}

/** The question a notification asks under its words, to be answered here. */
export function AskedForm(props: {
  item: NotificationSummary;
  actions: NotificationActions;
  draft: CardDraft | undefined;
}) {
  const { item, actions, draft } = props;
  const { reply } = item;
  if (!reply) return null;
  /** One that was not sent leaves its card open again. */
  const made = signal(0);
  const submit = asksFirst(reply, actions.submit(item.id, item.replyRound));
  return (
    <View class="gap-2 self-stretch">
      <Each of={[made()]} key={(time) => time}>
        {() => (
          <Drafted draft={draft}>
            {() => (
              <CardUi.ReplyCard
                form={reply}
                bare
                labels={cardLabels()}
                onSubmit={submit}
                draft={draft ? untracked(draft.draft) : undefined}
                onChange={draft?.onChange}
                onLinkPress={actions.openLink}
              />
            )}
          </Drafted>
        )}
      </Each>
      <If when={!submitsWithButtons(reply)}>
        <Words size="xs" tone="muted">
          {t('web.notifications.reply.oneAnswer')}
        </Words>
      </If>
    </View>
  );
}

/** A link a notification carries, as it is written. */
export function NotificationUrl(props: {
  url: string;
  open: (href: string) => void;
}) {
  return (
    <BaseButton
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no link element; the role is its link.
      role="link"
      class="min-w-0 shrink self-start rounded-(--radius-xs) focus-visible:outline-2 focus-visible:outline-ring"
      onPress={() => props.open(props.url)}
    >
      <Text class="truncate text-body text-primary-strong underline">
        {props.url}
      </Text>
    </BaseButton>
  );
}

/** The button that shows what an edited one said before. */
export function VersionsButton(props: {
  count: number;
  open: boolean;
  onPress: () => void;
}): JSX.Element {
  return (
    <BaseButton
      class="-ml-1.5 h-7 flex-row items-center gap-1.5 self-start rounded-(--radius-sm) px-1.5 hover:bg-surface-hover selected:bg-primary-tint focus-visible:outline-2 focus-visible:outline-ring"
      selected={props.open}
      accessibilityState={{ expanded: props.open }}
      onPress={props.onPress}
    >
      <Icon icon={IconHistory} size="sm" tone="accent" />
      <Text class="text-caption font-heading text-primary-strong">
        {props.count === 1
          ? t('web.notifications.versions.openEdited.one', { count: 1 })
          : t('web.notifications.versions.openEdited.other', {
              count: props.count,
            })}
      </Text>
    </BaseButton>
  );
}
