/**
 * `@hatch/ui/surfaces`: how the build-generated entry of an App with native
 * widgets registers them (`app/__hatch_widgets.tsx`) and starts the surface
 * a host asks for (`app/__hatch_entry.tsx`), and how a stand-in host (a dev
 * harness) applies the theme a shell would send (`applyHostTheme`), and how
 * a shell UI that splits its surface gives each part its pane
 * (`PaneLayout`, `currentPane`), puts something above a list page's list
 * (`ListTopContext`), says that a page holds a view of the host's
 * (`holdsHostedView`), shows the language its user picked
 * (`showLanguage`), names the window otherwise than its page's title
 * (`nameWindow`), draws Markdown outside a card (`MarkdownDocument`),
 * shows a page in place of all its sections (`OverPage`), answers a desktop
 * menu (`goBack`, `toggleSidebar`), finds a page by its name
 * (`SearchPalette`, with `overlayShown` for its shortcut), keeps a text's
 * mentions while another field edits it (`MentionField`, `trimMentioned`) and
 * tells whether it holds
 * anything else (`onlyMentions`), shows the steps of an Agent's reply
 * (`StepRow`) under the line of its work (`WorkLine`), reads an Agent's
 * Markdown as plain text (`markdownAsCopied`), lets a button's label take
 * several lines (`WrapLabelsContext`) and draws a
 * part of its screen in another theme (`defineTheme`, `ThemeScope`,
 * `DetailThemeContext`), for which it asks what `AppShell` has around a page
 * (`SectionsContext`), and leads back from a list's item to the page it was
 * opened from (`DetailOriginContext`), and how a shell that has windows of its
 * own on a desk lists the sections itself (`SectionsListedContext`), shows a
 * page on the desk's ground (`GroundContext`), opens a menu from anything
 * it draws (`TriggerMenu`) and draws an icon on a colour (`Glyph`), and how the
 * platform UI on a phone (`deskPhone`) draws in the Desk's design: a page's
 * bar and ground (`PhonePageContext`), rows outside a card
 * (`PlainRowsContext`), a composer's tools (`ComposerToolsContext`) and App
 * tiles that say their state (`StatusTile`, `AddIconTile`), and where a
 * display has its status bar along a side (`SideStripFrame`). Not for App
 * source.
 */
export {
  applyHostTheme,
  defineTheme,
  registerWidgets,
  startSurfaces,
} from './core/mount';
export type { WidgetSurfaceHost } from './core/mount';
export { windowSides } from './core/corner';
export {
  GroundContext,
  SIDEBAR_WIDTH,
  SectionsContext,
  SectionsListedContext,
  currentPane,
} from './core/env';
export { Glyph } from './icons/Icon';
export type { GlyphColor } from './icons/Icon';
export { TriggerMenu } from './feedback/TriggerMenu';
export { showLanguage } from './core/language';
export { nameWindow } from './core/shell';
export { WrapLabelsContext, overlayShown } from './core/overlay';
export { holdsHostedView } from './core/hosted-view';
export {
  ListBodyContext,
  ListTopContext,
  PhonePageContext,
  PlainRowsContext,
} from './core/list-top';
export type { ListBody, ListTop, PhonePage } from './core/list-top';
export { deskPhone, largeText } from './core/env';
export { CountedLabel } from './display/List';
export { RowMenu } from './display/RowActions';
export { ComposerToolsContext } from './core/surface';
export { AddIconTile, StatusTile } from './display/IconTile';
export { PhoneGround } from './layout/Ground';
export { PaneLayout } from './core/pane';
export type { PaneLayoutProps } from './core/pane';
export { MentionField } from './chat/MentionField';
export type { MentionFieldProps } from './chat/MentionField';
export { ThreadPlaceContext } from './chat/thread-place';
export type { ThreadPlace } from './chat/thread-place';
export { onlyMentions, trimMentioned } from './chat/mentions';
export { markdownAsCopied } from './chat/Markdown';
export { StepDiff, StepRow, StepText, WorkLine } from './chat/Steps';
export type { StepMark } from './chat/Steps';
export { MarkdownDocument } from './card/card';
export { SideStripFrame, sideStripOn } from './navigation/side-strip';
export { OverPage } from './navigation/OverPage';
export { goBack } from './navigation/back';
export {
  DetailOriginContext,
  PageNavContext,
  SectionBeneathContext,
  StackOriginContext,
  StillPagesContext,
  toggleSidebar,
} from './navigation/nav-context';
export type { DetailOrigin } from './navigation/nav-context';
export { SearchPalette } from './navigation/SearchPalette';
export type { SearchPaletteProps } from './navigation/SearchPalette';
export type { SearchGroup, SearchOption } from './navigation/search';
export {
  DetailThemeContext,
  ThemeScope,
  ThemeScopeContext,
  usePaint,
} from './core/theme-scope';
export { splitAtFold } from './core/fold';
export type { PaneFold, PaneSplit } from './core/fold';
export { Spinner } from './display/Spinner';
export { DrawnAvatar } from './display/Display';
