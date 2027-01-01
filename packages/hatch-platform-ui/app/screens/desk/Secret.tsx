/** What the instance shows once, as a desk's dialog has it: what to know
 * about it, and the values with a button each that copies them. */
import { View } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Icon,
  IconAlertCircle,
  IconAlertTriangle,
  IconButton,
  IconCopy,
} from '@hatch/ui';
import type { Ctx } from '../context';
import { Code, Rich, Words, copierOf } from './parts';

/** A value under its name, to copy. */
export function ShownValue(props: {
  ctx: Ctx;
  label: string;
  copyLabel: string;
  value: string;
}) {
  const copy = copierOf(props.ctx);
  return (
    <View class="gap-1 self-stretch">
      <Words size="xs" tone="muted">
        {props.label}
      </Words>
      <View class="flex-row items-start gap-2 self-stretch">
        <View class="min-w-0 flex-1">
          <Code text={props.value} />
        </View>
        {copy ? (
          <IconButton
            size="sm"
            icon={IconCopy}
            label={props.copyLabel}
            onPress={() => copy(props.value)}
          />
        ) : null}
      </View>
    </View>
  );
}

/** A note on a ground of its color. */
export function Note(props: {
  tone: 'warning' | 'neutral' | 'danger';
  title?: string;
  children: string;
}) {
  return (
    <View
      class={`flex-row gap-3 self-stretch rounded-(--radius-md) px-4 py-3 ${props.tone === 'warning' ? 'bg-warning-tint' : props.tone === 'danger' ? 'bg-danger-tint' : 'bg-surface-hover'}`}
    >
      <Icon
        icon={props.tone === 'warning' ? IconAlertTriangle : IconAlertCircle}
        tone={props.tone === 'neutral' ? 'muted' : props.tone}
      />
      <View class="min-w-0 flex-1">
        {props.title ? <Words strong>{props.title}</Words> : null}
        <Words>{props.children}</Words>
      </View>
    </View>
  );
}

type Shown = {
  /** What to do with it, over it. */
  lead?: JSX.Element;
  ctx: Ctx;
  secret: string;
};

export function SigningSecret(props: Shown) {
  return (
    <View class="gap-4 self-stretch">
      {props.lead}
      <Note tone="warning">
        {t('web.notifications.value.signingSecret.notice')}
      </Note>
      <ShownValue
        ctx={props.ctx}
        label={t('web.notifications.value.signingSecret.text')}
        copyLabel={t('web.notifications.value.signingSecret.copy')}
        value={props.secret}
      />
    </View>
  );
}

/** How to push to a channel, with its token where that is known. */
export function PushTo(props: {
  lead?: JSX.Element;
  ctx: Ctx;
  token: string | null;
  url: string;
  example: string;
}) {
  return (
    <View class="gap-3 self-stretch">
      {props.lead}
      {props.token ? (
        <>
          <Note tone="warning">
            {t('web.notifications.value.channelToken.notice')}
          </Note>
          <ShownValue
            ctx={props.ctx}
            label={t('web.notifications.value.channelToken.text')}
            copyLabel={t('web.notifications.value.channelToken.copy')}
            value={props.token}
          />
        </>
      ) : null}
      <ShownValue
        ctx={props.ctx}
        label={t('web.notifications.value.pushUrl.text')}
        copyLabel={t('web.notifications.value.pushUrl.copy')}
        value={props.url}
      />
      <ShownValue
        ctx={props.ctx}
        label={t('web.notifications.value.example.text')}
        copyLabel={t('web.notifications.value.example.copy')}
        value={props.example}
      />
      <Rich
        size="xs"
        tone="muted"
        text={t('web.notifications.channels.bodyFields')}
      />
    </View>
  );
}
