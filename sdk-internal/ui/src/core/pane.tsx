/**
 * `PaneLayout`: a part of the surface that lays out on its own, for a shell
 * UI that splits its surface (an App shown beside its sections, a display
 * that folds). Not for App source: an App's layouts follow its surface.
 */
import type { JSX } from 'nsh';
import { PaneContext } from './env';
import type { PaneFold } from './fold';

export type PaneLayoutProps = {
  /** The pane's width in points (reactive). */
  width: () => number;
  /** The vertical fold across the pane, in its points; none by default. */
  fold?: () => PaneFold | null;
  children?: JSX.Element;
};

/** Its children lay out in a pane of their own: the library's layouts in
 * it (`AppShell`, `ListDetailPage`, `Stack`) follow `width` and `fold`
 * rather than the surface's. */
export function PaneLayout(props: PaneLayoutProps): JSX.Element {
  const fold = props.fold;
  return (
    <PaneContext.Provider
      value={{ width: props.width, fold: fold ?? (() => null) }}
    >
      {props.children}
    </PaneContext.Provider>
  );
}
