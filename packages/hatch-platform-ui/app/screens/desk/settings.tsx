/** The parts of the settings: on a desk as the React UI draws them, a heading
 * over cards of sections; elsewhere a page of sections. */
import { Text, View } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { Icon, Page, Section } from '@hatch/ui';
import type { IconData, IconTone, PageWidth } from '@hatch/ui';
import { OnDesk } from '../OnDesk';
import { GroupCard, PageHeading, WindowBody } from './kit';

/** One of the pages of the settings. */
export function SettingsPageFrame(props: {
  title: string;
  description?: string;
  actions?: JSX.Element;
  /** Off a desk, where the page is not read again by itself. */
  more?: JSX.Element;
  width?: PageWidth;
  onRefresh?: () => Promise<void>;
  children?: JSX.Element;
}) {
  return (
    <OnDesk
      desk={() => (
        <WindowBody size={1080} label={props.title}>
          <PageHeading
            title={props.title}
            description={props.description}
            actions={props.actions}
          />
          {props.children}
        </WindowBody>
      )}
      else={() => (
        <Page
          title={props.title}
          description={props.description}
          width={props.width ?? 'narrow'}
          onRefresh={props.onRefresh}
          actions={
            <>
              {props.actions}
              {props.more}
            </>
          }
        >
          {props.children}
        </Page>
      )}
    />
  );
}

/** What a card is about, and its action. */
export function CardHeading(props: {
  title: string;
  description?: string;
  actions?: JSX.Element;
}) {
  return (
    <View class="flex-row flex-wrap items-start justify-between gap-x-4 gap-y-2.5">
      <View class="min-w-0 flex-1 gap-0.5" style={{ flexBasis: 240 }}>
        <Text
          // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
          role="header"
          accessibilityLevel={2}
          class="text-subsection font-heading text-foreground"
        >
          {props.title}
        </Text>
        {props.description ? (
          <Text class="text-body text-muted-foreground">
            {props.description}
          </Text>
        ) : null}
      </View>
      {props.actions}
    </View>
  );
}

/** One thing to set: a card on a desk, else a section of the page. */
export function SettingsSection(props: {
  title: string;
  description?: string;
  actions?: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    <OnDesk
      desk={() => (
        <GroupCard padded>
          <CardHeading
            title={props.title}
            description={props.description}
            actions={props.actions}
          />
          {props.children}
        </GroupCard>
      )}
      else={() => (
        <Section
          title={props.title}
          description={props.description}
          actions={props.actions}
        >
          {props.children}
        </Section>
      )}
    />
  );
}

/** A row in a padded card: lines over and under it, no edge beside it. */
export function CardRow(props: {
  icon?: IconData;
  tone?: IconTone;
  lead?: JSX.Element;
  title?: string;
  marks?: JSX.Element;
  trailing?: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    <View class="-mt-px min-h-16 flex-row items-center gap-3 border-t border-hairline py-3">
      {props.lead}
      {props.icon ? (
        <View
          class={`size-8.5 shrink-0 items-center justify-center rounded-(--radius-md) ${props.tone === 'muted' ? 'bg-muted' : 'bg-primary-tint'}`}
        >
          <Icon icon={props.icon} size="lg" tone={props.tone ?? 'accent'} />
        </View>
      ) : null}
      <View class="min-w-0 flex-1 gap-1">
        {props.title === undefined ? null : (
          <View class="min-w-0 flex-row items-center gap-2">
            <Text class="min-w-0 shrink truncate text-body font-heading text-foreground">
              {props.title}
            </Text>
            {props.marks}
          </View>
        )}
        {props.children}
      </View>
      {props.trailing ? (
        <View class="shrink-0 flex-row items-center gap-1">
          {props.trailing}
        </View>
      ) : null}
    </View>
  );
}

/** Rows between two lines. */
export function CardRows(props: { children?: JSX.Element }) {
  return (
    <View class="self-stretch border-y border-hairline">{props.children}</View>
  );
}

/** Nothing in a card yet. */
export function CardEmpty(props: {
  icon: IconData;
  title: string;
  text: string;
}) {
  return (
    <View
      class="items-center justify-center gap-3 self-stretch border-y border-hairline p-8"
      style={{ minHeight: 180 }}
    >
      <View class="size-10.5 items-center justify-center rounded-full bg-primary-tint">
        <Icon icon={props.icon} size="xl" tone="accent" />
      </View>
      <View class="items-center gap-0.5">
        <Text class="text-center text-body font-heading text-foreground">
          {props.title}
        </Text>
        <Text class="text-center text-body text-muted-foreground">
          {props.text}
        </Text>
      </View>
    </View>
  );
}

/** A small red button without a frame. */
export function QuietDanger(props: {
  label: string;
  /** Says more than the label. */
  name: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <BaseButton
      class="h-7 items-center justify-center rounded-(--radius-sm) px-2.5 hover:bg-danger-tint focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
      accessibilityLabel={props.name}
      disabled={props.disabled}
      onPress={props.onPress}
    >
      <Text class="text-control-sm font-label text-danger-strong">
        {props.label}
      </Text>
    </BaseButton>
  );
}
