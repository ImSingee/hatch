import { Text, View } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { BAR_TEXT, FOCUS_RING } from '../core/styles';
import type { ControlSize, IconData } from '../core/types';
import { Spinner } from '../display/Spinner';
import { TooltipBubble } from '../feedback/Tooltip';
import {
  byLook,
  deskPhone,
  largeText,
  look,
  mobileLook,
  touch,
} from '../core/env';
import {
  BarActionsContext,
  InOverlayContext,
  StackedActionsContext,
  WrapLabelsContext,
} from '../core/overlay';
import { Glyph } from '../icons/Icon';
import type { GlyphColor, IconSize } from '../icons/Icon';
import { SurfaceContext } from '../core/surface';
import { usePaint } from '../core/theme-scope';
import type { Surface } from '../core/surface';
import { FormContext } from './form-context';

/**
 * `primary` for the one main action of a view; `default` for others;
 * `tint` for a secondary action that should still read as the accent;
 * `subtle` for low-emphasis actions in toolbars and rows; `danger` for
 * destructive actions; `danger-tint` for a destructive action beside the
 * main one (a card's "Deny"), red without the weight of a fill.
 */
export type ButtonKind =
  | 'primary'
  | 'default'
  | 'tint'
  | 'subtle'
  | 'danger'
  | 'danger-tint';

const KIND: Record<ButtonKind, string> = {
  primary:
    'bg-primary hover:bg-primary-pressed active:bg-primary-pressed active:translate-y-px',
  default:
    'border border-hairline bg-card hover:bg-surface-hover active:bg-surface-pressed',
  tint: 'bg-primary-tint hover:bg-primary-tint-hover active:bg-primary-tint-hover',
  subtle: 'hover:bg-surface-hover active:bg-surface-pressed',
  danger:
    'bg-danger hover:bg-danger-pressed active:bg-danger-pressed active:translate-y-px',
  'danger-tint':
    'bg-danger-tint hover:bg-danger-tint-hover active:bg-danger-tint-hover',
};

const LABEL_COLOR: Record<ButtonKind, string> = {
  primary: 'text-primary-foreground',
  default: 'text-foreground',
  tint: 'text-primary-tint-foreground',
  subtle: 'text-foreground',
  danger: 'text-destructive-foreground',
  'danger-tint': 'text-danger-tint-foreground',
};

const GLYPH_COLOR: Record<ButtonKind, GlyphColor> = {
  primary: 'primary-foreground',
  default: 'foreground',
  tint: 'primary-tint-foreground',
  subtle: 'foreground',
  danger: 'destructive-foreground',
  'danger-tint': 'danger-tint-foreground',
};

/** DESIGN.md "Button"; touch screens get 44-point targets. The heights are
 * the least on every look: a button grows with a larger text size. */
const SIZE: Record<ControlSize, string> = {
  sm: 'min-h-7.5 px-3 py-0.5 pointer-coarse:min-h-9',
  md: 'min-h-9 px-4 py-1 pointer-coarse:min-h-11',
  lg: 'min-h-11.5 px-5 py-1.5 pointer-coarse:min-h-12.5',
};

const INNER_GAP: Record<ControlSize, string> = {
  sm: 'gap-1.5',
  md: 'gap-2',
  lg: 'gap-2',
};

const SQUARE: Record<ControlSize, string> = {
  sm: 'size-7.5 pointer-coarse:size-9',
  md: 'size-9 pointer-coarse:size-11',
  lg: 'size-11.5 pointer-coarse:size-12.5',
};

const LABEL: Record<ControlSize, string> = {
  sm: 'text-control-sm font-label',
  md: 'text-body font-label pointer-coarse:text-control',
  lg: 'text-control font-heading',
};

const ICON: Record<ControlSize, IconSize> = { sm: 'sm', md: 'md', lg: 'lg' };

/** Icon buttons on iOS and Android draw 20- and 24-point icons. */
const PLATFORM_ICON: Record<ControlSize, IconSize> = {
  sm: 'lg',
  md: '2xl',
  lg: '2xl',
};

const BASE = `flex-row items-center justify-center rounded-(--radius-md) transition-colors disabled:opacity-50 ${FOCUS_RING}`;

/**
 * iOS: filled, tinted and gray buttons with rounded corners, plain ones in
 * the accent; a press darkens or dims them. 34, 44 and 50 points tall;
 * `sm` is a capsule.
 */
const IOS_KIND: Record<ButtonKind, string> = {
  primary: 'bg-primary active:bg-primary-pressed',
  // The gray fill: the page's ground on a card, a card on the ground
  // (`iosDefaultFill`); both are fills the theme validation checks.
  default: 'active:opacity-60',
  tint: 'bg-primary-tint active:bg-primary-tint-hover',
  subtle: 'active:opacity-50',
  danger: 'bg-danger active:bg-danger-pressed',
  'danger-tint': 'bg-danger-tint active:bg-danger-tint-hover',
};

const IOS_LABEL_COLOR: Record<ButtonKind, string> = {
  ...LABEL_COLOR,
  subtle: 'text-primary-strong',
};

const IOS_GLYPH_COLOR: Record<ButtonKind, GlyphColor> = {
  ...GLYPH_COLOR,
  subtle: 'primary-strong',
};

const IOS_SIZE: Record<ControlSize, string> = {
  sm: 'min-h-8.5 rounded-full px-4 py-1.5',
  md: 'min-h-11 px-5 py-2',
  lg: 'min-h-12.5 px-6 py-2.5',
};

const IOS_SQUARE: Record<ControlSize, string> = {
  sm: 'size-8.5 rounded-full',
  md: 'size-11',
  lg: 'size-12.5',
};

const IOS_LABEL: Record<ControlSize, string> = {
  sm: 'text-ios-subhead font-semibold',
  md: 'text-ios-body font-semibold',
  lg: 'text-ios-body font-semibold',
};

/**
 * Android (Material 3): pill-shaped filled, outlined, tonal and text
 * buttons, 40, 48 and 56 points tall; a press lays the state colour over
 * them. Icon buttons are circles.
 */
const ANDROID_KIND: Record<ButtonKind, string> = {
  primary: 'bg-primary active:bg-primary-pressed',
  default: 'border border-control-border active:bg-surface-pressed',
  tint: 'bg-primary-tint active:bg-primary-tint-hover',
  subtle: 'active:bg-surface-pressed',
  danger: 'bg-danger active:bg-danger-pressed',
  'danger-tint': 'bg-danger-tint active:bg-danger-tint-hover',
};

const ANDROID_LABEL_COLOR: Record<ButtonKind, string> = {
  ...LABEL_COLOR,
  default: 'text-primary-strong',
  subtle: 'text-primary-strong',
};

const ANDROID_GLYPH_COLOR: Record<ButtonKind, GlyphColor> = {
  ...GLYPH_COLOR,
  default: 'primary-strong',
  subtle: 'primary-strong',
};

const ANDROID_SIZE: Record<ControlSize, string> = {
  sm: 'min-h-10 px-4 py-2',
  md: 'min-h-12 px-6 py-2.5',
  lg: 'min-h-14 px-8 py-3',
};

const ANDROID_SQUARE: Record<ControlSize, string> = {
  sm: 'size-10',
  md: 'size-12',
  lg: 'size-14',
};

const ANDROID_LABEL: Record<ControlSize, string> = {
  sm: 'text-m3-label-lg font-medium',
  md: 'text-m3-label-lg font-medium',
  lg: 'text-m3-title-md font-medium',
};

/**
 * macOS: push buttons with a hairline edge on the card colour, the main one
 * filled with the accent; 24, 28 and 36 points tall, 13-point labels; a
 * hover tints them, as pointer controls do.
 */
const MAC_KIND: Record<ButtonKind, string> = {
  primary: 'bg-primary hover:bg-primary-pressed active:bg-primary-pressed',
  default:
    'border border-hairline bg-card shadow-card hover:bg-surface-hover active:bg-surface-pressed',
  tint: 'bg-primary-tint hover:bg-primary-tint-hover active:bg-primary-tint-hover',
  subtle: 'hover:bg-surface-hover active:bg-surface-pressed',
  danger: 'bg-danger hover:bg-danger-pressed active:bg-danger-pressed',
  'danger-tint':
    'bg-danger-tint hover:bg-danger-tint-hover active:bg-danger-tint-hover',
};

const MAC_SIZE: Record<ControlSize, string> = {
  sm: 'min-h-6 px-2.5 py-0.5',
  md: 'min-h-7 px-3 py-0.5',
  lg: 'min-h-9 px-4 py-1',
};

const MAC_SQUARE: Record<ControlSize, string> = {
  sm: 'size-6',
  md: 'size-7',
  lg: 'size-9',
};

const MAC_LABEL: Record<ControlSize, string> = {
  sm: 'text-mac-callout font-medium',
  md: 'text-mac-body font-semibold',
  lg: 'text-mac-body font-semibold',
};

/**
 * Windows 11 (Fluent): standard and accent buttons, 28, 32 and 40 points
 * tall; the standard one lifts on a darker bottom edge.
 */
const WIN_KIND: Record<ButtonKind, string> = {
  primary: 'bg-primary hover:bg-primary-pressed active:bg-primary-pressed',
  default:
    'border border-hairline border-b-control-border bg-card hover:bg-muted active:bg-surface-pressed',
  tint: 'bg-primary-tint hover:bg-primary-tint-hover active:bg-primary-tint-hover',
  subtle: 'hover:bg-surface-hover active:bg-surface-pressed',
  danger: 'bg-danger hover:bg-danger-pressed active:bg-danger-pressed',
  'danger-tint':
    'bg-danger-tint hover:bg-danger-tint-hover active:bg-danger-tint-hover',
};

const WIN_SIZE: Record<ControlSize, string> = {
  sm: 'min-h-7 px-2.5 py-0.5',
  md: 'min-h-8 px-3 py-0.5',
  lg: 'min-h-10 px-5 py-1',
};

const WIN_SQUARE: Record<ControlSize, string> = {
  sm: 'size-7',
  md: 'size-8',
  lg: 'size-10',
};

const WIN_LABEL: Record<ControlSize, string> = {
  sm: 'text-win-label font-semibold',
  md: 'text-win-label font-semibold',
  lg: 'text-win-body font-semibold',
};

/** The Desk's buttons on a phone: 36, 44 and 50 points tall, a white one with
 * a hairline beside the filled main one, quiet ones in the accent. */
const PHONE_KIND: Record<ButtonKind, string> = {
  primary: 'bg-primary active:bg-primary-pressed',
  default: 'border border-hairline bg-card active:bg-muted',
  tint: 'bg-primary-tint active:bg-primary-tint-hover',
  subtle: 'active:bg-surface-hover',
  danger: 'bg-danger active:bg-danger-pressed',
  'danger-tint': 'bg-danger-tint active:bg-danger-tint-hover',
};

const PHONE_SIZE: Record<ControlSize, string> = {
  sm: 'min-h-9 px-3.5 py-1',
  md: 'min-h-11 px-4.5 py-2',
  lg: 'min-h-12.5 px-5 py-2.5',
};

const PHONE_SQUARE: Record<ControlSize, string> = {
  sm: 'size-9 rounded-full',
  md: 'size-11 rounded-full',
  lg: 'size-12.5 rounded-full',
};

const PHONE_LABEL: Record<ControlSize, string> = {
  sm: 'text-control-sm font-label',
  md: 'text-control font-label',
  lg: 'text-body-lg font-heading',
};

/** A button's classes on the App's look. */
const STYLE = byLook({
  phone: {
    base: `flex-row items-center justify-center rounded-(--radius-md) transition-colors disabled:opacity-50 ${FOCUS_RING}`,
    kind: PHONE_KIND,
    size: PHONE_SIZE,
    square: PHONE_SQUARE,
    label: PHONE_LABEL,
    labelColor: IOS_LABEL_COLOR,
    glyphColor: IOS_GLYPH_COLOR,
    iconKind: PHONE_KIND,
    // Icons beside a title are quiet; the accent marks the main action.
    iconGlyph: { ...GLYPH_COLOR, subtle: 'muted-foreground' as GlyphColor },
  },
  web: {
    base: BASE,
    kind: KIND,
    size: SIZE,
    square: SQUARE,
    label: LABEL,
    labelColor: LABEL_COLOR,
    glyphColor: GLYPH_COLOR,
    iconKind: KIND,
    iconGlyph: GLYPH_COLOR,
  },
  ios: {
    base: `flex-row items-center justify-center rounded-(--radius-md) transition-opacity disabled:opacity-40 ${FOCUS_RING}`,
    kind: IOS_KIND,
    size: IOS_SIZE,
    square: IOS_SQUARE,
    label: IOS_LABEL,
    labelColor: IOS_LABEL_COLOR,
    glyphColor: IOS_GLYPH_COLOR,
    // Bar and row icons are plain, in the accent.
    iconKind: IOS_KIND,
    iconGlyph: IOS_GLYPH_COLOR,
  },
  android: {
    base: `flex-row items-center justify-center rounded-full transition-colors disabled:opacity-40 ${FOCUS_RING}`,
    kind: ANDROID_KIND,
    size: ANDROID_SIZE,
    square: ANDROID_SQUARE,
    label: ANDROID_LABEL,
    labelColor: ANDROID_LABEL_COLOR,
    glyphColor: ANDROID_GLYPH_COLOR,
    // Icon buttons keep the content colour; the accent marks actions.
    iconKind: { ...ANDROID_KIND, subtle: 'active:bg-surface-pressed' },
    iconGlyph: { ...ANDROID_GLYPH_COLOR, subtle: 'foreground' as GlyphColor },
  },
  macos: {
    base: `flex-row items-center justify-center rounded-(--radius-xs) transition-colors disabled:opacity-50 ${FOCUS_RING}`,
    kind: MAC_KIND,
    size: MAC_SIZE,
    square: MAC_SQUARE,
    label: MAC_LABEL,
    labelColor: LABEL_COLOR,
    glyphColor: GLYPH_COLOR,
    iconKind: MAC_KIND,
    iconGlyph: GLYPH_COLOR,
  },
  windows: {
    base: `flex-row items-center justify-center rounded-(--radius-xs) transition-colors disabled:opacity-50 ${FOCUS_RING}`,
    kind: WIN_KIND,
    size: WIN_SIZE,
    square: WIN_SQUARE,
    label: WIN_LABEL,
    labelColor: LABEL_COLOR,
    glyphColor: GLYPH_COLOR,
    iconKind: WIN_KIND,
    iconGlyph: GLYPH_COLOR,
  },
});

export type ButtonProps = {
  /** The button's text, in sentence case: a verb for what it does. */
  label: string;
  kind?: ButtonKind;
  /** `sm` 30, `md` 36 (default), `lg` 46 points tall; taller on touch;
   * on macOS 24, 28 and 36, on Windows 28, 32 and 40. */
  size?: ControlSize;
  /** An icon before the label. */
  icon?: IconData;
  /** An icon after the label, such as a chevron for a menu. */
  iconEnd?: IconData;
  /** Shows a spinner in place of the label and ignores presses. */
  loading?: boolean;
  disabled?: boolean;
  /** Fills the width of its container. */
  fullWidth?: boolean;
  /** `submit` submits the `Form` the button is in. */
  type?: 'button' | 'submit';
  /** Takes the keyboard focus when it is made (macOS, Windows, the web): for
   * a step that takes the place of the one the user pressed a button in. */
  autoFocus?: boolean;
  onPress?: () => void;
};

/** A button in a page's bar on iOS and Android: iOS's plain bar button,
 * Material's action icon or text button. */
function BarButton(props: ButtonProps): JSX.Element {
  const paint = usePaint();
  const form = FormContext();
  const ios = look === 'ios';
  const busy = () =>
    props.loading === true ||
    (props.type === 'submit' && form !== null && form.submitting());
  const press = () => {
    if (busy()) return;
    if (props.type === 'submit' && form) form.submit();
    props.onPress?.();
  };
  const tone = (): GlyphColor =>
    props.kind === 'danger' ? 'danger-strong' : 'primary-strong';
  const textTone = () =>
    props.kind === 'danger' ? 'text-danger-strong' : 'text-primary-strong';
  return (
    <BaseButton
      onPress={press}
      disabled={
        props.disabled === true ||
        (props.type === 'submit' && form !== null && form.disabled())
      }
      accessibilityLabel={busy() ? `${props.label}, working` : props.label}
      class={paint(
        [
          'flex-row items-center justify-center disabled:opacity-40',
          deskPhone
            ? 'h-11 min-w-11 rounded-full px-2.5 active:bg-surface-hover'
            : ios
              ? 'h-11 min-w-11 rounded-(--radius-md) px-2 active:opacity-50'
              : props.icon
                ? 'size-12 rounded-full active:bg-surface-pressed'
                : 'min-h-10 rounded-full px-3 active:bg-surface-pressed',
          FOCUS_RING,
        ].join(' '),
      )}
    >
      {busy() ? (
        <Spinner size="lg" color={tone()} />
      ) : props.icon ? (
        <Glyph
          icon={props.icon}
          size="2xl"
          color={
            props.kind === 'danger' || (ios && !deskPhone)
              ? tone()
              : deskPhone
                ? 'muted-foreground'
                : 'foreground'
          }
        />
      ) : (
        <Text
          maxFontSizeMultiplier={BAR_TEXT}
          class={paint(
            deskPhone
              ? `text-control font-label ${textTone()}`
              : ios
                ? `text-ios-body ${props.kind === 'primary' || props.type === 'submit' ? 'font-semibold' : 'font-regular'} ${textTone()}`
                : `text-m3-label-lg font-medium ${textTone()}`,
          )}
        >
          {props.label}
        </Text>
      )}
    </BaseButton>
  );
}

/** iOS's gray button on the fill it sits on. */
function iosDefaultFill(surface: Surface): string {
  return surface === 'card' ? 'bg-background' : 'bg-card';
}

/** A button that runs an action of the App. */
export function Button(props: ButtonProps): JSX.Element {
  if (BarActionsContext()) return <BarButton {...props} />;
  const paint = usePaint();
  const form = FormContext();
  const surface = SurfaceContext();
  const stacked = StackedActionsContext();
  const wrap = WrapLabelsContext();
  const lines = () =>
    wrap
      ? 'text-center'
      : largeText()
        ? 'text-center line-clamp-3'
        : 'truncate';
  const kind = () =>
    props.kind ?? (props.type === 'submit' ? 'primary' : 'default');
  const size = () => props.size ?? (stacked ? 'lg' : 'md');
  const fullWidth = () => props.fullWidth === true || stacked;
  const busy = () =>
    props.loading === true ||
    (props.type === 'submit' && form !== null && form.submitting());
  const press = () => {
    if (busy()) return;
    if (props.type === 'submit' && form) form.submit();
    props.onPress?.();
  };
  return (
    // No wider than its place, so a long label ends in an ellipsis; beside
    // other content it keeps its width and leaves the shrinking to that.
    <View class={`max-w-full flex-row ${fullWidth() ? 'self-stretch' : ''}`}>
      <BaseButton
        ref={(ref) => {
          if (props.autoFocus) ref.focus();
        }}
        onPress={press}
        disabled={
          props.disabled === true ||
          (props.type === 'submit' && form !== null && form.disabled())
        }
        accessibilityLabel={busy() ? `${props.label}, working` : props.label}
        class={paint(
          [
            STYLE.base,
            look === 'ios' && !deskPhone && kind() === 'default'
              ? `${STYLE.kind[kind()]} ${iosDefaultFill(surface)}`
              : STYLE.kind[kind()],
            STYLE.size[size()],
            fullWidth() ? 'flex-1' : 'min-w-0 shrink',
          ].join(' '),
        )}
        // Room above and below a label of several lines.
        style={
          wrap
            ? { minHeight: 44, paddingTop: 10, paddingBottom: 10 }
            : undefined
        }
      >
        <View
          class={`flex-row items-center justify-center min-w-0 shrink ${INNER_GAP[size()]}`}
          classList={{ invisible: busy() }}
        >
          {props.icon ? (
            <Glyph
              icon={props.icon}
              size={ICON[size()]}
              color={STYLE.glyphColor[kind()]}
            />
          ) : null}
          <Text
            class={paint(
              `${STYLE.label[size()]} ${STYLE.labelColor[kind()]} min-w-0 shrink ${lines()}`,
            )}
          >
            {props.label}
          </Text>
          {props.iconEnd ? (
            <Glyph
              icon={props.iconEnd}
              size={ICON[size()]}
              color={STYLE.glyphColor[kind()]}
            />
          ) : null}
        </View>
        {busy() ? (
          <View class="absolute inset-0 items-center justify-center">
            <Spinner size={ICON[size()]} color={STYLE.glyphColor[kind()]} />
          </View>
        ) : null}
      </BaseButton>
    </View>
  );
}

export type IconButtonProps = {
  icon: IconData;
  /** What the button does. Screen readers read it, and desktops show it as
   * a tooltip. */
  label: string;
  /** Default `subtle`. */
  kind?: ButtonKind;
  size?: ControlSize;
  disabled?: boolean;
  /** A toggle that is on (a pressed state for screen readers). */
  selected?: boolean;
  onPress?: () => void;
};

/** A square button with an icon only. */
export function IconButton(props: IconButtonProps): JSX.Element {
  const paint = usePaint();
  const inOverlay = InOverlayContext();
  const surface = SurfaceContext();
  const kind = () => props.kind ?? 'subtle';
  const size = () => props.size ?? 'md';
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={props.disabled}
      selected={props.selected}
      accessibilityLabel={props.label}
      tooltip={
        touch || inOverlay ? undefined : <TooltipBubble label={props.label} />
      }
      class={paint(
        [
          STYLE.base,
          props.selected
            ? 'bg-primary-tint'
            : look === 'ios' && !deskPhone && kind() === 'default'
              ? `${STYLE.iconKind[kind()]} ${iosDefaultFill(surface)}`
              : STYLE.iconKind[kind()],
          STYLE.square[size()],
        ].join(' '),
      )}
    >
      <Glyph
        icon={props.icon}
        size={mobileLook ? PLATFORM_ICON[size()] : ICON[size()]}
        color={
          props.selected ? 'primary-tint-foreground' : STYLE.iconGlyph[kind()]
        }
      />
    </BaseButton>
  );
}
