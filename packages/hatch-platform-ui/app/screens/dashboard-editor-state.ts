/**
 * Editing one dashboard's widgets and layouts: the draft, what it started
 * from, and saving it. The Desk keeps an unsaved draft when the user leaves
 * the editor, so Back, a link or another section loses nothing.
 *
 * A save whose answer was lost may have gone through. The dashboard is read
 * again then: the draft in place means it did; anything else says nothing
 * yet, as the request may still be on its way, so the draft stays locked
 * until the user asks once more.
 *
 * A widget its App no longer offers keeps the draft from being saved, not
 * from being edited: the user takes it off and saves the rest.
 */
import { signal, untracked } from 'nsh';
import {
  addWidget,
  draftOf,
  dropWidget,
  layoutRequest,
  moveWidget,
  removeWidget,
  resizeWidget,
  sameDraft,
} from '../core/dashboard-draft';
import type { DashboardDraft } from '../core/dashboard-draft';
import { widgetKey } from '../core/desk';
import type {
  AvailableWidget,
  Breakpoint,
  DashboardDetail,
} from '../core/desk';
import { UiError } from '../core/errors';
import type { Ctx } from './ctx';

export type DraftStatus =
  | 'editing'
  | 'saving'
  /** Reading what a save whose answer was lost came to. */
  | 'checking'
  /** The save did not go through; the draft can be saved again. */
  | 'notSaved'
  /** The dashboard changed elsewhere: the draft cannot be saved. */
  | 'conflict'
  /** Not known whether the save went through. */
  | 'unknown';

/** Refusals after which nothing was saved, for certain. */
const REFUSED = ['invalid', 'forbidden', 'not_found', 'unauthenticated'];

export type DashboardEditor = ReturnType<typeof createDashboardEditor>;

export function createDashboardEditor(
  instance: Pick<
    Ctx['instance'],
    'dashboard' | 'saveDashboardLayout' | 'availableWidgets'
  >,
  detail: DashboardDetail,
  /** The dashboard as the instance has it now: saved, or read again. */
  current: (detail: DashboardDetail) => void,
) {
  const { id } = detail.dashboard;
  const baseline = signal<DashboardDraft>(draftOf(detail));
  const draft = signal<DashboardDraft>(untracked(baseline));
  const status = signal<DraftStatus>('editing');
  const failure = signal<unknown>(null);
  /** The widgets that were gone when a save was last refused for one. */
  const gone = signal<ReadonlySet<string>>(new Set());
  /** Ids for added widgets, until the instance gives them its own. */
  let added = 0;

  const takes = () => status() === 'editing' || status() === 'notSaved';
  const dirty = () => !sameDraft(baseline(), draft());
  const change = (next: DashboardDraft | null) => {
    if (next === null || !untracked(takes)) return;
    draft.set(next);
    failure.set(null);
    status.set('editing');
  };
  const start = (from: DashboardDetail) => {
    baseline.set(draftOf(from));
    draft.set(untracked(baseline));
    gone.set(new Set());
    failure.set(null);
    status.set('editing');
    current(from);
  };
  /** What a refused save (409) came to. The dashboard changed elsewhere only
   * if its revision did; else widgets of the draft are gone. */
  const clashed = async (error: UiError): Promise<boolean> => {
    let read: DashboardDetail;
    try {
      read = await instance.dashboard(id);
    } catch (unread) {
      const refused = error.code === 'widget_unavailable';
      failure.set(refused ? error : unread);
      status.set(refused ? 'notSaved' : 'unknown');
      return false;
    }
    // This save may have been the one that changed it, sent again by
    // something in between.
    if (sameDraft(draftOf(read), untracked(draft))) {
      start(read);
      return true;
    }
    if (read.revision !== untracked(baseline).revision) {
      status.set('conflict');
      return false;
    }
    // The dashboard leaves out one it had. Only one added here needs the list
    // of what the Apps offer, which lacks an App being deployed, too.
    const offered = await instance.availableWidgets().catch(() => null);
    const had = new Set(untracked(baseline).widgets.map((entry) => entry.id));
    const shown = new Set(read.widgets.map((entry) => entry.id));
    const keys = offered && new Set(offered.map(widgetKey));
    gone.set(
      new Set(
        untracked(draft)
          .widgets.filter((entry) =>
            had.has(entry.id)
              ? !shown.has(entry.id)
              : keys !== null && !keys.has(widgetKey(entry)),
          )
          .map((entry) => entry.id),
      ),
    );
    failure.set(error);
    status.set('notSaved');
    return false;
  };
  /** Reads the dashboard again; whether it is the draft that was sent. */
  const saved = async (otherwise: DraftStatus): Promise<boolean> => {
    try {
      const read = await instance.dashboard(id);
      if (sameDraft(draftOf(read), untracked(draft))) {
        start(read);
        return true;
      }
      status.set(otherwise);
    } catch (error) {
      failure.set(error);
      status.set('unknown');
    }
    return false;
  };

  return {
    id,
    draft,
    status,
    failure,
    /** The draft differs from the dashboard. */
    dirty,
    /** The draft can be changed and saved. */
    takes,
    /** The ids of the draft's widgets no App offers any more. */
    gone: () =>
      draft()
        .widgets.map((widget) => widget.id)
        .filter((widget) => gone().has(widget)),
    /** It can be let go: not while a save may still go through. */
    discardable: () => takes() || status() === 'conflict',

    add(widget: AvailableWidget) {
      added += 1;
      change(addWidget(untracked(draft), widget, `new-${added}`));
    },
    remove: (widget: string) => change(removeWidget(untracked(draft), widget)),
    move: (breakpoint: Breakpoint, widget: string, dx: number, dy: number) =>
      change(moveWidget(untracked(draft), breakpoint, widget, dx, dy)),
    drop: (
      breakpoint: Breakpoint,
      widget: string,
      to: { x: number; y: number },
    ) => change(dropWidget(untracked(draft), breakpoint, widget, to)),
    resize: (
      breakpoint: Breakpoint,
      widget: string,
      size: { w: number; h: number },
    ) => change(resizeWidget(untracked(draft), breakpoint, widget, size)),

    /** Saves the draft; whether the dashboard is now as drawn here. */
    async save(): Promise<boolean> {
      if (!untracked(takes)) return false;
      if (!untracked(dirty)) return true;
      status.set('saving');
      failure.set(null);
      try {
        start(
          await instance.saveDashboardLayout(
            layoutRequest(id, untracked(baseline), untracked(draft)),
          ),
        );
        return true;
      } catch (error) {
        const code = error instanceof UiError ? error.code : null;
        if (code !== null && REFUSED.includes(code)) {
          failure.set(error);
          status.set('notSaved');
          return false;
        }
        return code === 'conflict' || code === 'widget_unavailable'
          ? clashed(error as UiError)
          : saved('unknown');
      }
    },

    /** Asks again whether an unknown save went through. */
    async check(): Promise<boolean> {
      if (untracked(status) !== 'unknown') return false;
      status.set('checking');
      failure.set(null);
      return saved('notSaved');
    },

    /** Lets the draft go and starts from the dashboard as it is now. */
    async reload(): Promise<void> {
      start(await instance.dashboard(id));
    },
  };
}
