import type { ReactNode } from 'react';
import {
  InsideDeskShellProvider,
  WindowFrameProvider,
} from '~components/desk/desk-context';
import classes from './page-shell.module.css';

/**
 * The signed-in layout inside a Hatch client (see `isPageHost`): the page
 * alone. The client has the Desk, the sections and the Apps as screens of its
 * own, so none of them is here, and no App runs in this view: it holds the
 * user's session on the platform.
 */
export function PageShell({ children }: { children: ReactNode }) {
  return (
    <main className={classes.stage}>
      <InsideDeskShellProvider value>
        <WindowFrameProvider value="page">{children}</WindowFrameProvider>
      </InsideDeskShellProvider>
    </main>
  );
}
