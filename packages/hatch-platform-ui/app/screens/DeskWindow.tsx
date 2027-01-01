/** The desk's ground, and the title bar of a window on it. */
import { Text, View } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Icon,
  IconButton,
  IconMaximize,
  IconMinimize,
  IconMinus,
  IconX,
  If,
} from '@hatch/ui';
import type { IconTileIcon } from '@hatch/ui';

/** What marks a window: its page's icon, or its App's picture. */
export type WindowIcon =
  | { kind: 'page'; icon: typeof IconX }
  | { kind: 'app'; icon: IconTileIcon };

/** The desk: three soft shapes on the theme's ground. */
export function DeskGround() {
  return (
    <View
      class="absolute inset-0 overflow-hidden bg-background"
      style={{ pointerEvents: 'none' }}
      importantForAccessibility="no-hide-descendants"
    >
      <View
        class="absolute rounded-full bg-ground-accent"
        style={{ top: -220, right: -160, width: 760, height: 760 }}
      />
      <View
        class="absolute bg-ground-warm"
        style={{
          bottom: -180,
          left: -140,
          width: 620,
          height: 520,
          borderRadius: 120,
          transform: [{ rotate: '-12deg' }],
        }}
      />
      <View
        class="absolute bg-ground-fresh"
        style={{
          top: 520,
          left: '46%',
          width: 340,
          height: 340,
          borderRadius: 80,
          transform: [{ rotate: '18deg' }],
        }}
      />
    </View>
  );
}

/** A window's title bar: what it shows, its own tools, and the buttons that
 * minimise, maximise and close it. */
export function WindowBar(props: {
  title: string;
  icon: WindowIcon;
  tools?: JSX.Element;
  /** Only an App goes on running while its window is away. */
  onMinimise?: () => void;
  minimiseLabel?: string;
  maximized?: boolean;
  /** Not for a window beside another: both are maximized together. */
  onMaximize?: () => void;
  onClose: () => void;
  closeLabel?: string;
}) {
  const toggle = () => props.onMaximize?.();
  return (
    <View class="h-12 shrink-0 flex-row items-center gap-2.5 self-stretch border-b border-hairline bg-muted pl-4 pr-2.5">
      {/* As on a desktop, a double click on the bar maximizes or restores.
          The button does it for the keyboard and screen readers. */}
      <View
        class="min-w-0 flex-1 flex-row items-center gap-2.5 self-stretch"
        accessible={false}
        focusable={false}
        onPress={(event) => {
          if (event.clickCount === 2) toggle();
        }}
      >
        {props.icon.kind === 'app' ? (
          <Avatar
            name={props.icon.icon.name}
            src={props.icon.icon.src}
            colorKey={props.icon.icon.colorKey}
            shape="tile"
            size="sm"
            decorative
          />
        ) : (
          <View class="size-6 items-center justify-center rounded-(--radius-xs) bg-surface-pressed">
            <Icon icon={props.icon.icon} size="sm" />
          </View>
        )}
        <Text class="min-w-0 shrink truncate text-body font-heading text-foreground">
          {props.title}
        </Text>
      </View>
      {props.tools ? (
        <View class="flex-row items-center gap-1 pr-1.5">{props.tools}</View>
      ) : null}
      <View class="flex-row items-center gap-1.5">
        <IconButton
          icon={IconMinus}
          kind="default"
          size="sm"
          label={props.minimiseLabel ?? t('windows.minimise')}
          disabled={!props.onMinimise}
          onPress={() => props.onMinimise?.()}
        />
        <If when={props.onMaximize !== undefined}>
          <IconButton
            icon={props.maximized ? IconMinimize : IconMaximize}
            kind="default"
            size="sm"
            label={
              props.maximized ? t('windows.restore') : t('windows.maximize')
            }
            onPress={toggle}
          />
        </If>
        <IconButton
          icon={IconX}
          kind="default"
          size="sm"
          label={props.closeLabel ?? t('windows.close')}
          onPress={props.onClose}
        />
      </View>
    </View>
  );
}
