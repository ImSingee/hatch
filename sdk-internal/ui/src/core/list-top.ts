/**
 * What a shell UI draws at the top of a list page's list column, for the
 * time another surface has the column beside it and nothing may be over
 * that one (`@hatch/ui/surfaces`). Never set in an App.
 */
import { context } from 'nsh';
import type { JSX } from 'nsh';
import type { PaneSplit } from './fold';

export type ListTop = {
  shown: () => boolean;
  /** Covers the window's top inset, and the window controls' corner. */
  content: () => JSX.Element;
};

export const ListTopContext = context<ListTop | null>(null);

/**
 * True where a shell UI draws a list's rows on the ground itself, without a
 * sheet, lines or chevrons (`@hatch/ui/surfaces`). Never set in an App.
 */
export const PlainRowsContext = context<boolean>(false);

/** What a shell UI on a phone shows on a list page in place of the plain
 * list: something above it, or a list of its own. Never set in an App. */
export type ListBody = {
  /** Under the title, over the search field and the list. */
  top?: () => JSX.Element;
  /** In place of the rows, while there are some. */
  rows?: () => JSX.Element;
  /** Reads the list again when it is pulled down. */
  onRefresh?: () => Promise<unknown>;
  /** A line over the title. */
  eyebrow?: () => string | undefined;
  /** No search field. */
  noSearch?: () => boolean;
  /** An item takes the whole width over a fold too: no list beside it. */
  acrossFold?: boolean;
  /** Controls in the bar of an item's page; `undefined` for none. */
  itemActions?: (key: string) => JSX.Element | undefined;
};

export const ListBodyContext = context<ListBody | null>(null);

/** How a shell UI on a phone shows one of its pages, where that is not as
 * most are. Never set in an App. */
export type PhonePage = {
  /** The ground alone, without its shapes: a page to read or sign in on. */
  plain?: boolean;
  /** The description is a short line over the title, not text under it. */
  eyebrow?: boolean;
  /** A page that does not scroll: its `ChatThread` runs on under the tab bar,
   * and keeps that much room after its last item. */
  underBar?: boolean;
  /** Its content is an App, and its actions are icons: where Back stands
   * beside the page (`side-strip.tsx`) they stand under it, and the App has
   * the page whole, without a bar. */
  iconActions?: boolean;
  /** What follows the page's content. Over a fold it stands beside it, with
   * the title over the content alone. */
  second?: {
    /** The two parts of the pane; `null`: one under the other. */
    split: () => PaneSplit | null;
    content: () => JSX.Element;
  };
};

export const PhonePageContext = context<PhonePage>({});
