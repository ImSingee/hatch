/**
 * What a shell UI draws at the top of a list page's list column, for the
 * time another surface has the column beside it and nothing may be over
 * that one (`@hatch/ui/surfaces`). Never set in an App.
 */
import { context } from 'nsh';
import type { JSX } from 'nsh';

export type ListTop = {
  shown: () => boolean;
  /** Covers the window's top inset, and the window controls' corner. */
  content: () => JSX.Element;
};

export const ListTopContext = context<ListTop | null>(null);
