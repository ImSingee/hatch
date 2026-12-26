/**
 * Test fixture: an App started for a background task. It takes the request,
 * registers its list, and tries a call of another capability the App may
 * hold, which a task's engine does not grant; a wrong refusal is reported as
 * a failed task.
 */
import { host } from 'nsh';

const { requestId } = host.params.backgroundTask as { requestId: string };

async function run() {
  let ok = false;
  await host.call('hatch.native.background-task.started', { requestId });
  await host.call('hatch.native.background-task.set', { tasks: [] });
  try {
    await host.call('hatch.native.alarm.list', {});
  } catch (error) {
    ok = (error as { code?: unknown } | null)?.code === 'ERR_ACCESS_DENIED';
  }
  await host.call('hatch.native.background-task.done', { requestId, ok });
}

void run();
