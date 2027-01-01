import { untracked } from 'nsh';
import type { JSX } from 'nsh';
import { If } from '@hatch/ui';
import type { ManageSection } from '../core/links';
import { DeskModeContext } from './desk-mode';

/** What an App's details in a window show first. */
export type ManagePlace = { section?: ManageSection; item?: string };

/** A page that a window on a desk shows another way than the rest. */
export function OnDesk(props: {
  desk: () => JSX.Element;
  else: () => JSX.Element;
}) {
  const desk = DeskModeContext();
  return (
    <If when={desk()} else={<>{untracked(() => props.else())}</>}>
      {untracked(() => props.desk())}
    </If>
  );
}
