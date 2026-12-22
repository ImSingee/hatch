/**
 * `PaneLayout`: a part of the surface that lays out on its own, for a shell
 * UI that splits its surface (an App shown beside its sections, a display
 * that folds). Not for App source: an App's layouts follow its surface.
 */
import type { JSX } from 'nsh';
import { PaneContext, currentPane } from './env';
import type { PaneFold } from './fold';

export type PaneLayoutProps = {
  /** The pane's width in points (reactive). */
  width: () => number;
  /** The vertical fold across the pane, in its points; none by default. */
  fold?: () => PaneFold | null;
  /** The pane is at the top left of the one around it, so the window
   * controls over that corner are over this pane's too. */
  corner?: boolean;
  /** Something above the pane covers the window's top inset: its pages do
   * not keep clear of it. As the pane around it by default. */
  belowTop?: boolean;
  children?: JSX.Element;
};

/** Its children lay out in a pane of their own: the library's layouts in
 * it (`AppShell`, `ListDetailPage`, `Stack`) follow `width` and `fold`
 * rather than the surface's. */
export function PaneLayout(props: PaneLayoutProps): JSX.Element {
  const fold = props.fold;
  const around = currentPane();
  return (
    <PaneContext.Provider
      value={{
        width: props.width,
        fold: fold ?? (() => null),
        corner: () => (props.corner ? around.corner() : null),
        belowTop: () => props.belowTop ?? around.belowTop(),
      }}
    >
      {props.children}
    </PaneContext.Provider>
  );
}
