import { Text, View, computed } from 'nsh';
import type { JSX } from 'nsh';
import { TextView } from 'nsh/base';
import { If } from '../core/control';

type Block = ReturnType<typeof TextView.parse>['blocks'][number];

/** Whether the block shows without words of its own: a rule, code, a
 * table, or a picture in a line of text. */
function drawn(block: Block): boolean {
  switch (block.type) {
    case 'paragraph':
    case 'heading':
      return JSON.stringify(block.content).includes('"type":"image"');
    case 'blockquote':
    case 'details':
      return block.children.some(drawn);
    case 'list':
      return block.items.some((item) => item.children.some(drawn));
    default:
      return true;
  }
}

/** `markdown` as plain text; `null` when it cannot be shown as Markdown:
 * NSH's reader fails on some texts (`- <!--`, then `1. a`) and on blocks
 * nested past 64, and reads others as nothing (a comment, a link's
 * definition alone). While it streams in, a text may start as nothing. */
export function markdownText(
  markdown: string,
  streaming = false,
): string | null {
  try {
    const document = TextView.parse(markdown, { streaming });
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
  const readable = computed(
    () => markdownText(props.markdown, props.streaming === true) !== null,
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
        // Never a text the reader fails on, whichever updates first.
        markdown={readable() ? props.markdown : ''}
        options={{ streaming: props.streaming === true }}
        classes={{ root: props.root }}
        selectable={props.selectable}
        streamingCaret={props.streamingCaret}
        onLinkPress={(event) => props.onLinkPress?.(event.url)}
      />
    </If>
  );
}
