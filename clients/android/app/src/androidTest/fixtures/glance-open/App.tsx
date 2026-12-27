/**
 * Test fixture: an App that is open when a button of its widget is tapped.
 * The tap comes as an event, and it answers. `water.fail` fails, and
 * `water.wait` gets no answer. The other glance capability's answer, which
 * the App does not hold, must be refused.
 */
import { host } from 'nsh';

type Tap = { requestId: string; actionId: string };

async function run({ requestId, actionId }: Tap) {
  if (actionId === 'water.wait') return;
  let ok = false;
  try {
    await host.call('hatch.native.live-activity.actionDone', {
      requestId,
      ok: true,
    });
  } catch (error) {
    ok = (error as { code?: unknown } | null)?.code === 'ERR_ACCESS_DENIED';
  }
  await host.call('hatch.native.widget.actionDone', {
    requestId,
    ok: ok && actionId !== 'water.fail',
  });
}

host.on('hatch.glance-action', (tap) => {
  void run(tap as Tap);
});
void host.call('hatch.nav.setTitle', { title: 'listening' });
