/**
 * A dashboard's editor and the Desk beside it, against an instance whose
 * answers the test holds: what a read says about a save whose answer was
 * lost, and answers that come late or twice.
 */
import { describe, expect, it, vi } from 'vitest';
import type { DashboardDetail } from '../app/core/desk';
import { UiError } from '../app/core/errors';
import { createDesk } from '../app/screens/desk-state';
import { createPins } from '../app/screens/pins-state';
import type { Ctx } from '../app/screens/ctx';

vi.mock('nsh', () => ({
  signal<T>(initial: T) {
    let value = initial;
    const read = () => value;
    read.set = (next: T) => {
      value = next;
    };
    return read;
  },
  untracked: <T>(read: () => T) => read(),
}));

/** The dashboard `id` with these widgets, one below the other. */
function detailOf(
  id: string,
  revision: number,
  widgets: string[],
): DashboardDetail {
  const places = Object.fromEntries(
    widgets.map((widget, y) => [widget, { x: 0, y: y * 2, w: 3, h: 2 }]),
  );
  return {
    dashboard: {
      id,
      name: id,
      description: null,
      pinned: true,
      autoRefreshSeconds: 0,
    },
    widgets: widgets.map((widget) => ({
      id: widget,
      appId: 'beds',
      appSlug: 'beds',
      appName: 'Beds',
      widgetId: `w-${widget}`,
      name: widget,
      runtime: 'native',
      runtimeNamed: true,
      defaultSize: { w: 3, h: 2 },
      supportedSizes: [],
    })),
    layouts: { desktop: places, tablet: places, mobile: places },
    revision,
  } as DashboardDetail;
}

type Read = {
  id: string;
  answer: (detail: DashboardDetail) => Promise<void>;
  fail: () => Promise<void>;
};

/** Lets what follows an answer run. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve));

async function desk() {
  /** The reads of a dashboard nobody has answered. */
  const reads: Read[] = [];
  const save = vi.fn<(request: unknown) => Promise<DashboardDetail>>();
  const instance = {
    listDashboards: async () => [
      detailOf('a', 1, []).dashboard,
      detailOf('b', 1, []).dashboard,
    ],
    dashboard: (id: string) =>
      new Promise<DashboardDetail>((resolve, reject) => {
        reads.push({
          id,
          answer: (detail) => {
            resolve(detail);
            return settled();
          },
          fail: () => {
            reject(new UiError('network', 'Offline.'));
            return settled();
          },
        });
      }),
    saveDashboardLayout: save,
    listPins: async () => [],
    listApps: async () => [],
  };
  const ctx = { instance, host: {} } as unknown as Pick<
    Ctx,
    'host' | 'instance'
  >;
  const state = createDesk(ctx, createPins(ctx.instance));
  void state.refresh();
  await settled();
  const edit = async (detail: DashboardDetail) => {
    const editor = state.edit(
      detail.dashboard.id,
      new AbortController().signal,
    );
    await reads.pop()?.answer(detail);
    return editor;
  };
  return { state, reads, save, edit };
}

const lost = () => new UiError('network', 'No answer.');

describe("a dashboard's editor", () => {
  it('does not take a widget the instance hides for one it removed', async () => {
    const { reads, save, edit } = await desk();
    const editor = await edit(detailOf('a', 4, ['p1', 'p2']));
    editor.remove('p2');
    save.mockRejectedValueOnce(lost());
    const saving = editor.save();
    await settled();
    // The save never arrived, and the App of `p2` was archived meanwhile.
    await reads.pop()?.answer(detailOf('a', 4, ['p1']));
    expect(await saving).toBe(false);
    expect(editor.status()).toBe('unknown');
    const checking = editor.check();
    await reads.pop()?.answer(detailOf('a', 4, ['p1']));
    expect(await checking).toBe(false);
    save.mockResolvedValueOnce(detailOf('a', 5, ['p1']));
    expect(await editor.save()).toBe(true);
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ removedPlacementIds: ['p2'] }),
    );
  });

  it('keeps what is changed after a new version was loaded twice', async () => {
    const { reads, save, edit } = await desk();
    const editor = await edit(detailOf('a', 4, ['p1', 'p2']));
    editor.remove('p2');
    save.mockRejectedValueOnce(new UiError('conflict', 'Changed.'));
    const saving = editor.save();
    await settled();
    const changed = detailOf('a', 5, ['p1', 'p2', 'p3']);
    await reads.pop()?.answer(changed);
    await saving;
    expect(editor.status()).toBe('conflict');
    const before = reads.length;
    const loading = [editor.reload(), editor.reload()];
    const asked = reads.splice(before);
    await asked[0].answer(changed);
    editor.remove('p3');
    await asked[1]?.answer(changed);
    await Promise.all(loading);
    expect(editor.draft().widgets.map((widget) => widget.id)).toEqual([
      'p1',
      'p2',
    ]);
  });
});

describe('the Desk beside an editor', () => {
  it('takes a read of its dashboard while another one is saved', async () => {
    const { state, reads, save, edit } = await desk();
    await reads.shift()?.answer(detailOf('a', 1, ['p1']));
    const editor = await edit(detailOf('b', 1, ['q1']));
    void state.readDetail();
    editor.remove('q1');
    save.mockResolvedValueOnce(detailOf('b', 2, []));
    await editor.save();
    await reads.pop()?.answer(detailOf('a', 2, ['p1', 'p2']));
    expect(state.detail()?.detail.revision).toBe(2);
  });

  it('leaves out a read of the dashboard from before its save', async () => {
    const { state, reads, save, edit } = await desk();
    await reads.shift()?.answer(detailOf('a', 1, ['p1']));
    const editor = await edit(detailOf('a', 1, ['p1']));
    void state.readDetail();
    editor.remove('p1');
    save.mockResolvedValueOnce(detailOf('a', 2, []));
    await editor.save();
    await reads.pop()?.answer(detailOf('a', 1, ['p1']));
    expect(state.detail()?.detail.revision).toBe(2);
  });

  it('drops the failure of a dashboard the editor could read', async () => {
    const { state, reads, edit } = await desk();
    await reads.shift()?.fail();
    expect(state.detailFailed()?.id).toBe('a');
    await edit(detailOf('a', 1, ['p1']));
    expect(state.detailFailed()).toBeNull();
    expect(state.detail()?.id).toBe('a');
  });
});
