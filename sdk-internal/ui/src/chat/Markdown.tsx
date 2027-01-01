import { Text, View, cleanup, computed, effect, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { TextView } from 'nsh/base';
import { linkAction } from '../card/form';
import { If } from '../core/control';
import { askLinks } from '../core/shell';
import { readableMarkdown } from '../markdown';

type Block = ReturnType<typeof TextView.parse>['blocks'][number];

/** Whether the block shows without words of its own: a rule, code, a
 * table, or a picture in a line of text. */
function drawn(block: Block): boolean {
  const pictured = (content: unknown) =>
    JSON.stringify(content).includes('"type":"image"');
  switch (block.type) {
    case 'paragraph':
    case 'heading':
      return pictured(block.content);
    case 'details':
      return pictured(block.summary) || block.children.some(drawn);
    case 'blockquote':
      return block.children.some(drawn);
    case 'list':
      return block.items.some((item) => item.children.some(drawn));
    default:
      return true;
  }
}

/** `markdown` as plain text; `null` when it cannot be shown as Markdown:
 * NSH's reader fails on some texts (`- > <!--`, then `1. a`) and on what nests
 * too deep (from about 15 lists or 30 quotes in each other), and reads others
 * as nothing (a comment, a link's definition alone). While it streams in, a
 * text may start as nothing. */
export function markdownText(
  markdown: string,
  streaming = false,
): string | null {
  try {
    const document = TextView.parse(readableMarkdown(markdown), { streaming });
    const text = TextView.plainText(document);
    return streaming ||
      text.trim() !== '' ||
      markdown.trim() === '' ||
      document.blocks.some(drawn)
      ? text
      : null;
  } catch {
    return null;
  }
}

/** The blocks with the marks their lists show, as text: `plainText` leaves
 * them out. */
function withMarks(blocks: Block[], depth = 0): Block[] {
  return blocks.map((block) => {
    if (block.type === 'blockquote' || block.type === 'details')
      return { ...block, children: withMarks(block.children, depth) };
    if (block.type !== 'list') return block;
    const items = block.items.map((item, at) => {
      const mark =
        item.checked !== undefined
          ? item.checked && '✓'
          : block.ordered
            ? `${(block.start ?? 1) + at}.`
            : (['•', '◦'][depth] ?? '▪');
      const children = withMarks(item.children, depth + 1);
      if (!mark) return { ...item, children };
      const text = { type: 'text' as const, text: `${mark} ` };
      const [first, ...rest] = children;
      return {
        ...item,
        children:
          first?.type === 'paragraph' || first?.type === 'heading'
            ? [{ ...first, content: [text, ...first.content] }, ...rest]
            : [{ type: 'paragraph' as const, content: [text] }, ...children],
      };
    });
    return { ...block, items };
  });
}

/** `markdown` as a copy of the shown text has it, its lists' marks with it;
 * its source where it cannot be shown as Markdown. */
export function markdownAsCopied(markdown: string): string {
  if (markdownText(markdown) === null) return markdown;
  const document = TextView.parse(readableMarkdown(markdown), {});
  return TextView.plainText({
    ...document,
    blocks: withMarks(document.blocks),
  });
}

/** How often a text that streams in is looked at, in milliseconds. */
const LOOK = 500;

/** Whether `markdown` can be shown as Markdown. Reading all of it for each
 * piece that arrives would cost more than showing it, so a text that streams
 * in is looked at now and then, and once more when it ends: until then the
 * view keeps what it showed of a text it cannot read. */
function readableAsMarkdown(
  markdown: () => string,
  streaming: () => boolean,
): () => boolean {
  const look = () =>
    untracked(() => markdownText(markdown(), streaming()) !== null);
  const soFar = signal(look());
  let next: ReturnType<typeof setTimeout> | undefined;
  effect(() => {
    markdown();
    if (!streaming()) return;
    next ??= setTimeout(() => {
      next = undefined;
      soFar.set(look());
    }, LOOK);
  });
  cleanup(() => clearTimeout(next));
  return computed(() =>
    streaming() ? soFar() : markdownText(markdown()) !== null,
  );
}

/** Markdown an Agent wrote; where it cannot be shown, its source: never
 * nothing. */
export function ChatMarkdown(props: {
  markdown: string;
  /** Takes the width beside it: `self-stretch`, `flex-1`. */
  class: string;
  /** The look of its text. */
  root: string;
  streaming?: boolean;
  streamingCaret?: JSX.Element;
  selectable?: boolean;
  onLinkPress?: (url: string) => void;
}): JSX.Element {
  if (!props.onLinkPress) askLinks();
  const readable = readableAsMarkdown(
    () => props.markdown,
    () => props.streaming === true,
  );
  return (
    <If
      when={readable()}
      else={
        <View class={props.class} selectable={props.selectable}>
          <Text class={props.root}>{props.markdown}</Text>
        </View>
      }
    >
      <TextView
        class={props.class}
        markdown={readable() ? readableMarkdown(props.markdown) : ''}
        options={{ streaming: props.streaming === true }}
        classes={{ root: props.root }}
        selectable={props.selectable}
        streamingCaret={props.streamingCaret}
        onLinkPress={(event) => linkAction(event.url, props.onLinkPress)?.()}
      />
    </If>
  );
}
