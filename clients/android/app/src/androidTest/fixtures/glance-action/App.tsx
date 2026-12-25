/**
 * Test fixture: an App started for a tap on its widget's button. It tries
 * the other glance capability's answer first, which the tap's engine does
 * not grant, and reports a wrong refusal as a failed tap.
 */
import { host } from 'nsh';

const { requestId } = host.params.glanceAction as { requestId: string };

async function run() {
  let ok = false;
  try {
    await host.call('hatch.native.live-activity.actionDone', {
      requestId,
      ok: true,
    });
  } catch (error) {
    ok = (error as { code?: unknown } | null)?.code === 'ERR_ACCESS_DENIED';
  }
  await host.call('hatch.native.widget.actionDone', { requestId, ok });
}

void run();
