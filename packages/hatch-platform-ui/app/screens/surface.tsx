/** A running App session in a view of the UI's own (`apps.attach`). */
import { cleanup, untracked } from 'nsh';
import { holdsHostedView } from '@hatch/ui/surfaces';
import type { HostApps } from '../host/api';
import { attacher } from './apps-state';
import { randomId } from './context';

/** The host's view, attached once it is laid out; a new view (the pane
 * crossed the wide/narrow width, the App opened again) attaches again. */
export function AttachedSurface(props: {
  sessionId: string;
  Surface: HostApps['Surface'];
  attach: (sessionId: string, viewId: string) => Promise<boolean>;
  onGone: (sessionId: string) => void;
  onFailed: (sessionId: string) => void;
}) {
  const viewId = `hatch-app-${randomId()}`;
  const once = attacher(
    untracked(() => props.sessionId),
    viewId,
    props.attach,
    props.onGone,
    props.onFailed,
  );
  cleanup(() => once.stop());
  holdsHostedView();
  const { Surface } = props;
  return <Surface viewId={viewId} onLayout={once.onLayout} />;
}
