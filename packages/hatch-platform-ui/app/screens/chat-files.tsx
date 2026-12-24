/** Files dropped on a chat, on the desktops: the area that takes them and
 * how it says so while a drag is over it. */
import { View, signal } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import { Icon, IconPaperclip, If, Text } from '@hatch/ui';
import type { Handed } from '../host/handed';

export function FileDropArea(props: {
  /** Files can be taken now; else a drop does nothing. */
  enabled: boolean;
  onFiles: (files: Handed) => void;
  /** Web links dropped without a file: the area takes them from the field
   * under the pointer, which would have written them. */
  onLinks: (links: string[]) => void;
  children: JSX.Element;
}): JSX.Element {
  const over = signal(false);
  return (
    <View
      class="min-h-0 flex-1 self-stretch"
      onFileDragEnter={
        props.enabled
          ? (event) =>
              over.set(event.uris.length > 0 || event.mimeTypes.length > 0)
          : undefined
      }
      onFileDragLeave={props.enabled ? () => over.set(false) : undefined}
      onFileDrop={
        props.enabled
          ? (event) => {
              over.set(false);
              const { files, uris, mimeTypes, links } = event;
              if (files.length > 0 || uris.length > 0)
                props.onFiles({
                  files: files.flatMap(({ file }) => file ?? []),
                  uris,
                  mimeTypes,
                  tooLarge: files.filter(({ file }) => file === null),
                });
              else if (links.length > 0) props.onLinks(links);
            }
          : undefined
      }
    >
      {props.children}
      <If when={over() && props.enabled}>
        <View class="pointer-events-none absolute inset-2 items-center justify-center rounded-(--radius-lg) border-2 border-dashed border-primary bg-surface-panel">
          <View class="flex-row items-center gap-2 rounded-full bg-primary-tint px-4 py-2">
            <Icon icon={IconPaperclip} />
            <Text>{t('chat.dropFiles')}</Text>
          </View>
        </View>
      </If>
    </View>
  );
}
