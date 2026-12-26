/**
 * Test fixture of the iOS and Android clients' tests: an App that is open and
 * runs a background task. The task asks the backend and never ends by itself; once
 * that answer came, however late, the App asks again as it does when its
 * user acts.
 */
import { host, mount, Text } from 'nsh';

const ask = () =>
  host
    .call('hatch.rpc', {
      service: 'probe.v1.ProbeService',
      method: 'Ask',
      message: {},
    })
    .catch(() => undefined);

host.on('hatch.background-task', (request) => {
  const { requestId } = request as { requestId: string };
  void (async () => {
    await host.call('hatch.native.background-task.started', { requestId });
    await ask();
    await ask();
  })();
});
// Says that it listens.
void host.call('hatch.nav.setTitle', { title: 'ready' });
mount(() => <Text>task probe</Text>);
