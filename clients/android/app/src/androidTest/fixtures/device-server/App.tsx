/** Test fixture: an App that has a server from its start, also off screen, and says what it was asked. */
import { host, mount, Text } from 'nsh';

host.on('hatch.native.device-http.request', (request) => {
  const { requestId, path } = request as { requestId: string; path: string };
  void host.call('hatch.native.device-http.respond', {
    requestId,
    status: 200,
    headers: {},
    body: `asked for ${path}`,
    encoding: 'utf8',
  });
});
void host.call('hatch.native.device-http.start', { background: true });
mount(() => <Text>device server</Text>);
