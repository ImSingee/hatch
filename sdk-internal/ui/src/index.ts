/**
 * `@hatch/ui`: the component library of native-runtime Apps. App code
 * imports its whole UI from here; see
 * `skills/building-apps/references/design-system.md`.
 */

// State and start-up.
export { computed as memo, effect, resource, signal } from 'nsh';
export { Each, If } from './core/control';
export type { EachProps, IfProps } from './core/control';
export { mount } from './core/mount';
export { setLabels } from './core/labels';
export type { LibraryLabels } from './core/labels';
export { onScreen } from './core/shell';
export type {
  Action,
  Align,
  ControlSize,
  Justify,
  Space,
  Tone,
} from './core/types';

// Layout.
export { Page } from './layout/Page';
export type { PageProps, PageWidth } from './layout/Page';
export { Card, Divider, Section } from './layout/Card';
export type { CardProps, DividerProps, SectionProps } from './layout/Card';
export { Grid, Row, Stack } from './layout/Stack';
export type { GridProps, RowProps, StackProps } from './layout/Stack';
export { Tile, TileGrid } from './layout/TileGrid';
export type { TileGridProps, TileProps } from './layout/TileGrid';

// Navigation.
export { AppShell } from './navigation/AppShell';
export type {
  AppSection,
  AppShellProps,
  AppShortcut,
  AppShortcuts,
} from './navigation/AppShell';
export { NavStack, createNavStack } from './navigation/NavStack';
export type {
  NavRoutes,
  NavStackProps,
  NavStackState,
} from './navigation/NavStack';
export { Tabs } from './navigation/Tabs';
export type { TabItem, TabsProps } from './navigation/Tabs';
export { PageDots } from './navigation/PageDots';
export type { PageDotsProps } from './navigation/PageDots';

// Input.
export { Button, IconButton } from './input/Button';
export { Checkbox, RadioGroup, Slider, Switch } from './input/Choice';
export type {
  CheckboxProps,
  RadioGroupProps,
  RadioOption,
  SliderProps,
  SwitchProps,
} from './input/Choice';
export { DatePicker } from './input/DatePicker';
export type { DatePickerProps } from './input/DatePicker';
export type { ButtonKind, ButtonProps, IconButtonProps } from './input/Button';
export { Field } from './input/Field';
export type { FieldProps } from './input/Field';
export { Form } from './input/Form';
export type { FieldValue, FormProps, FormValues } from './input/Form';
export { Combobox, Select } from './input/Select';
export type { ComboboxProps, SelectOption, SelectProps } from './input/Select';
export { NumberField, TextArea, TextField } from './input/TextField';
export type {
  NumberFieldProps,
  TextAreaProps,
  TextFieldKind,
  TextFieldProps,
} from './input/TextField';

// Display.
export {
  Avatar,
  Badge,
  EmptyState,
  Progress,
  Skeleton,
  Stat,
} from './display/Display';
export type {
  AvatarProps,
  AvatarSize,
  BadgeProps,
  EmptyStateProps,
  ProgressProps,
  SkeletonProps,
  StatProps,
} from './display/Display';
export { IconTile, IconTileGrid } from './display/IconTile';
export type {
  IconTileGridProps,
  IconTileIcon,
  IconTileProps,
} from './display/IconTile';
export { List, ListItem } from './display/List';
export type { ListItemProps, ListProps, RowAction } from './display/List';
export { DataTable } from './display/DataTable';
export type { DataTableColumn, DataTableProps } from './display/DataTable';
export { Heading, Text } from './display/Text';
export type { HeadingProps, TextProps, TextTone } from './display/Text';
export { Icon } from './icons/Icon';
export type { IconProps, IconSize, IconTone } from './icons/Icon';
export type { IconData } from './icons/icon-data';
export * from './icons/icons.gen';

// Feedback.
export { AlertDialog, Dialog, Sheet } from './feedback/Dialog';
export type { DialogProps, SheetProps } from './feedback/Dialog';
export { Menu } from './feedback/Menu';
export type { MenuEntry, MenuProps, MenuSearch } from './feedback/Menu';
export { Toast } from './feedback/Toast';
export type { ToastOptions, ToastTone } from './feedback/Toast';
export { Tooltip } from './feedback/Tooltip';
export type { TooltipProps } from './feedback/Tooltip';

// Chat.
export { ChatMessage, ChatThread } from './chat/Thread';
export type { ChatMessageProps, ChatThreadProps } from './chat/Thread';
export { AttachmentStrip, Composer } from './chat/Composer';
export type {
  Attachment,
  AttachmentStripProps,
  ComposerLabels,
  ComposerMention,
  ComposerMentions,
  ComposerProps,
  MentionOption,
  PastedFiles,
} from './chat/Composer';
export { AskCard } from './chat/AskCard';
export type {
  AskAnswer,
  AskCardLabels,
  AskCardProps,
  AskDraft,
  AskOption,
  AskQuestion,
} from './chat/AskCard';

// Page patterns.
export {
  DashboardPage,
  FormPage,
  ListDetailPage,
  SettingsPage,
} from './patterns/Patterns';
export type {
  DashboardPageProps,
  FormPageProps,
  ListDetailPageProps,
  SettingsPageProps,
} from './patterns/Patterns';
