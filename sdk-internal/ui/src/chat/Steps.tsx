import { Scroll, Text, View } from 'nsh';
import type { JSX, ScrollEvent, ScrollRef } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { Each, If } from '../core/control';
import { byLook } from '../core/env';
import { FOCUS_RING_INSET } from '../core/styles';
import { Spinner } from '../display/Spinner';
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconMinus,
  IconPlayerStop,
  IconSparkles,
} from '../icons/icons.gen';
import { Icon } from '../icons/Icon';
// Not from `Thread`: it draws Markdown, which a page with a step may do without.
import { KeepPlaceContext } from './keep-place';

/** How a step went, or that it is the Agent thinking. */
export type StepMark = 'running' | 'done' | 'failed' | 'canceled' | 'thinking';

const MARK = {
  // Shown as a `Spinner`.
  running: IconMinus,
  done: IconCheck,
  failed: IconAlertTriangle,
  canceled: IconMinus,
  thinking: IconSparkles,
};

/** The steps of a reply sit close, quieter than the text around them. On
 * the web they start flush with it, each mark in a small box, and the line
 * over the work ends in a divider. */
const STEP = byLook({
  phone: {
    row: 'min-h-11 gap-2 rounded-(--radius-sm) px-1',
    press: 'active:bg-surface-hover',
    text: 'text-ios-footnote',
    label: 'font-strong',
    code: 'text-ios-caption',
    mark: 'size-4',
    rail: 'ml-2',
    workRow: 'min-h-11 gap-2 rounded-(--radius-sm) px-1',
    workEnd: '',
  },
  web: {
    row: '-mx-1.5 min-h-7.5 gap-2 rounded-(--radius-sm) px-1.5 pointer-coarse:min-h-11',
    press: 'hover:bg-surface-hover active:bg-surface-pressed',
    text: 'text-control-sm',
    label: 'font-strong',
    code: 'text-caption',
    mark: 'size-5.5 rounded-(--radius-xs) border border-hairline',
    rail: 'ml-2.75',
    workRow:
      '-mx-1.5 min-h-6.5 gap-1.5 rounded-(--radius-sm) px-1.5 pointer-coarse:min-h-11',
    workEnd: 'border-b border-hairline pb-2',
  },
  ios: {
    row: 'min-h-11 gap-2 rounded-(--radius-md) px-2',
    press: 'active:bg-surface-pressed',
    text: 'text-ios-footnote',
    label: 'font-semibold',
    code: 'text-ios-footnote',
    mark: 'size-4',
    rail: 'ml-4',
    workRow: 'min-h-11 gap-2 rounded-(--radius-md) px-2',
    workEnd: '',
  },
  android: {
    row: 'min-h-12 gap-3 rounded-(--radius-md) px-2',
    press: 'active:bg-surface-pressed',
    text: 'text-m3-body-md',
    label: 'font-medium',
    code: 'text-m3-body-sm',
    mark: 'size-4',
    rail: 'ml-4',
    workRow: 'min-h-12 gap-3 rounded-(--radius-md) px-2',
    workEnd: '',
  },
  macos: {
    row: 'min-h-7 gap-1.5 rounded-(--radius-xs) px-1.5',
    press: 'hover:bg-surface-hover active:bg-surface-pressed',
    text: 'text-mac-callout',
    label: 'font-semibold',
    code: 'text-mac-callout',
    mark: 'size-4',
    rail: 'ml-4',
    workRow: 'min-h-7 gap-1.5 rounded-(--radius-xs) px-1.5',
    workEnd: '',
  },
  windows: {
    row: 'min-h-8 gap-2 rounded-(--radius-xs) px-2',
    press: 'hover:bg-surface-hover active:bg-surface-pressed',
    text: 'text-win-caption',
    label: 'font-semibold',
    code: 'text-win-caption',
    mark: 'size-4',
    rail: 'ml-4',
    workRow: 'min-h-8 gap-2 rounded-(--radius-xs) px-2',
    workEnd: '',
  },
});

export type StepRowProps = {
  /** What the step does: "Water the beds one by one". */
  label: string;
  /** What it works on, such as a path or a command, cut to one line. */
  detail?: string;
  /** The end of `detail` that gives way: a path keeps its file name. */
  detailCut?: 'start' | 'end';
  mark: StepMark;
  /** How it went, in words, for screen readers: "Running". */
  state?: string;
  open: boolean;
  /** Opens and closes the step; one without it has nothing to show. */
  onToggle?: () => void;
  /** What the open step shows: `StepText`, `StepDiff`. Made when it opens. */
  children?: JSX.Element;
};

/** One step of the Agent's work: a line that opens in place. */
export function StepRow(props: StepRowProps): JSX.Element {
  const keepPlace = KeepPlaceContext();
  const line = () => (
    <>
      <View class={`items-center justify-center ${STEP.mark}`}>
        <If
          when={props.mark === 'running'}
          else={
            <Icon
              icon={MARK[props.mark]}
              size="sm"
              tone={props.mark === 'failed' ? 'danger' : 'muted'}
            />
          }
        >
          <Spinner size="sm" color="muted-foreground" />
        </If>
      </View>
      <Text
        class={`max-w-[75%] shrink truncate ${STEP.text} ${STEP.label} text-foreground`}
      >
        {props.label}
      </Text>
      <Text
        class={`min-w-0 flex-1 truncate font-mono ${STEP.code} text-muted-foreground`}
        style={{
          textOverflow:
            props.detailCut === 'start' ? 'ellipsis-start' : 'ellipsis',
        }}
      >
        {props.detail ?? ''}
      </Text>
    </>
  );
  return (
    <View class="self-stretch">
      <If
        when={props.onToggle}
        else={<View class={`flex-row items-center ${STEP.row}`}>{line()}</View>}
      >
        <BaseButton
          onPress={() => keepPlace(() => props.onToggle?.())}
          expanded={props.open}
          accessibilityLabel={[props.label, props.detail, props.state]
            .filter(Boolean)
            .join(', ')}
          class={`flex-row items-center ${STEP.row} ${STEP.press} ${FOCUS_RING_INSET}`}
        >
          {line()}
          <Icon
            icon={props.open ? IconChevronDown : IconChevronRight}
            size="sm"
            tone="muted"
          />
        </BaseButton>
      </If>
      <If when={props.open && props.onToggle !== undefined}>
        <View
          class={`mb-2 gap-3 self-stretch border-l border-hairline py-1 pl-3 ${STEP.rail}`}
        >
          {props.children}
        </View>
      </If>
    </View>
  );
}

export type WorkLineProps = {
  /** What happened and how long it took: "Worked for 1m 12s". */
  text: string;
  /** The same for screen readers, without a time that counts on. */
  name: string;
  /** What it does now, or how many steps it took. */
  detail?: string;
  mark: Exclude<StepMark, 'thinking'> | 'incomplete';
  /** Whether the work shows under it; `null`: there is none to show. */
  open: boolean | null;
  onToggle: () => void;
};

const WORK_MARK = {
  done: null,
  failed: IconAlertTriangle,
  canceled: IconPlayerStop,
  incomplete: IconAlertCircle,
};

/** The line over the Agent's work on a reply, which it opens and folds
 * away: quieter than the answer, which the work is not. */
export function WorkLine(props: WorkLineProps): JSX.Element {
  const keepPlace = KeepPlaceContext();
  const mark = () => (props.mark === 'running' ? null : WORK_MARK[props.mark]);
  const line = () => (
    <>
      <If when={props.mark === 'running'}>
        <View class="size-4 items-center justify-center">
          <View class="size-2 rounded-full bg-primary animate-pulse motion-reduce:animate-none" />
        </View>
      </If>
      <If when={mark()}>
        {(icon) => (
          <Icon
            icon={icon()}
            size="sm"
            tone={props.mark === 'failed' ? 'danger' : 'muted'}
          />
        )}
      </If>
      <Text
        class={`shrink-0 tabular-nums ${STEP.text} ${STEP.label} text-muted-foreground`}
      >
        {props.text}
      </Text>
      <If when={props.detail}>
        {(detail) => (
          <Text
            class={`min-w-0 shrink truncate ${STEP.text} text-muted-foreground`}
          >
            {`· ${detail()}`}
          </Text>
        )}
      </If>
    </>
  );
  return (
    <View class={`self-stretch ${STEP.workEnd}`}>
      <If
        when={props.open !== null}
        else={
          <View class={`flex-row items-center self-start ${STEP.workRow}`}>
            {line()}
          </View>
        }
      >
        <BaseButton
          onPress={() => keepPlace(props.onToggle)}
          expanded={props.open === true}
          accessibilityLabel={[props.name, props.detail]
            .filter(Boolean)
            .join(', ')}
          class={`max-w-full flex-row items-center self-start ${STEP.workRow} ${STEP.press} ${FOCUS_RING_INSET}`}
        >
          {line()}
          <Icon
            icon={props.open ? IconChevronDown : IconChevronRight}
            size="sm"
            tone="muted"
          />
        </BaseButton>
      </If>
    </View>
  );
}

/** Keeps the end of a growing scroll view in view, while the user has not
 * scrolled up from it to read. `onChange`: they left it, or came back. */
function endHandle(onChange: (atEnd: boolean) => void) {
  let view: ScrollRef | null = null;
  let atEnd = true;
  return {
    bind(ref: ScrollRef) {
      view = ref;
    },
    scrolled({ offset, size, contentSize }: ScrollEvent) {
      // A line or so above it still counts.
      const now = offset.y + size.height >= contentSize.height - 24;
      if (now === atEnd) return;
      atEnd = now;
      onChange(now);
    },
    grown(height: number) {
      if (atEnd) view?.scrollTo({ y: height, animated: false });
    },
  };
}

/** A box no taller than a part of a phone's screen, whose content scrolls
 * in it. */
function StepBox(props: {
  label: string;
  follow?: boolean;
  onEnd?: (atEnd: boolean) => void;
  children?: JSX.Element;
}): JSX.Element {
  const end = endHandle((atEnd) => props.onEnd?.(atEnd));
  return (
    <View class="gap-1 self-stretch">
      <Text class={`${STEP.text} ${STEP.label} text-muted-foreground`}>
        {props.label}
      </Text>
      {/* The outline is not the scroll view's own: it would scroll away with
          the text. */}
      <View class="self-stretch overflow-hidden rounded-(--radius-sm) border border-hairline bg-card">
        <Scroll
          ref={(node) => end.bind(node)}
          class="max-h-64 grow-0 self-stretch"
          keyboardShouldPersistTaps="handled"
          onScroll={end.scrolled}
        >
          <View
            selectable
            class="self-stretch py-2"
            onLayout={({ bounds }) => {
              if (props.follow) end.grown(bounds.size.height);
            }}
          >
            {props.children}
          </View>
        </Scroll>
      </View>
    </View>
  );
}

export type StepTextProps = {
  /** What the text is: "Command", "Output". */
  label: string;
  text: string;
  /** `prose` for words (thinking), `code` (default) for anything else. */
  kind?: 'code' | 'prose';
  /** A text that stands for something else, such as "(no output)". */
  muted?: boolean;
  /** For a long text shown in part: how much is left out between `text`
   * and `end`. */
  gap?: string;
  end?: string;
  /** The text is still growing: its end stays in view. */
  follow?: boolean;
  /** The user scrolled away from the end, or back to it. */
  onEnd?: (atEnd: boolean) => void;
};

/** The most characters one view of a long text has. */
const PIECE = 8000;

/** A long text in pieces that end where a line does: one view of a million
 * characters takes long to lay out, and again with every change. A text
 * with no line end in reach stays whole there. */
function piecesOf(text: string): string[] {
  const pieces: string[] = [];
  let from = 0;
  while (text.length - from > PIECE) {
    const end = text.indexOf('\n', from + PIECE);
    if (end < 0) break;
    pieces.push(text.slice(from, end));
    from = end + 1;
  }
  pieces.push(text.slice(from));
  return pieces;
}

/** A labelled text of an open step. */
export function StepText(props: StepTextProps): JSX.Element {
  const style = () =>
    `px-3 ${props.kind === 'prose' ? STEP.text : `font-mono ${STEP.code}`} ${
      props.muted ? 'text-muted-foreground' : 'text-foreground'
    }`;
  return (
    <StepBox label={props.label} follow={props.follow} onEnd={props.onEnd}>
      <Each of={piecesOf(props.text)}>
        {(piece) => <Text class={style()}>{piece()}</Text>}
      </Each>
      <If when={props.gap}>
        {(gap) => (
          <>
            <Text class={`px-3 py-2 ${STEP.text} text-muted-foreground`}>
              {gap()}
            </Text>
            <Text class={style()}>{props.end ?? ''}</Text>
          </>
        )}
      </If>
    </StepBox>
  );
}

type DiffPart = { kind: 'added' | 'removed' | 'same'; text: string };

/** Lines of one kind that follow each other are one text: a long diff
 * makes few views. */
function diffParts(diff: string): DiffPart[] {
  const parts: { kind: DiffPart['kind']; lines: string[] }[] = [];
  for (const line of diff.split('\n')) {
    const kind = line.startsWith('+')
      ? 'added'
      : line.startsWith('-')
        ? 'removed'
        : 'same';
    const shown = line.replaceAll('\t', '   ');
    const last = parts.at(-1);
    if (last?.kind === kind) last.lines.push(shown);
    else parts.push({ kind, lines: [shown] });
  }
  return parts.map(({ kind, lines }) => ({ kind, text: lines.join('\n') }));
}

const DIFF_PART: Record<DiffPart['kind'], { box: string; text: string }> = {
  added: { box: 'bg-success-tint', text: 'text-success-tint-foreground' },
  removed: { box: 'bg-danger-tint', text: 'text-danger-tint-foreground' },
  same: { box: '', text: 'text-muted-foreground' },
};

/** What an edit changed: lines that begin with `+` or `-` stand out, each
 * with its sign, so colour is not all that tells them apart. */
export function StepDiff(props: { label: string; diff: string }): JSX.Element {
  return (
    <StepBox label={props.label}>
      <Each of={diffParts(props.diff)} key="index">
        {(part) => (
          <View class={`self-stretch px-3 ${DIFF_PART[part().kind].box}`}>
            <Text
              class={`font-mono ${STEP.code} ${DIFF_PART[part().kind].text}`}
            >
              {part().text}
            </Text>
          </View>
        )}
      </Each>
    </StepBox>
  );
}
