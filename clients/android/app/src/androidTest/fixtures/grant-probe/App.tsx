/**
 * Test fixture of the client's engine tests: an app that declares what the
 * built-in platform UI declares (scripts/test-device.sh writes its nsh.json
 * from packages/hatch-platform-ui/nsh.json), asks the test what to try
 * through `hatch.host.hello`, the one call every role makes, tries it, and
 * reports each result the same way.
 */
import { host, mount, Text } from 'nsh';

interface Plan {
  fetches: Record<string, string>;
  calls: string[];
}

async function attempt(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'OK';
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return typeof code === 'string' ? code : 'ERROR';
  }
}

async function probe() {
  const plan = (await host.call('hatch.host.hello', { probe: 'plan' })) as Plan;
  const results: Record<string, string> = {};
  for (const [name, url] of Object.entries(plan.fetches)) {
    results[`fetch:${name}`] = await attempt(() => fetch(url));
  }
  for (const call of plan.calls) {
    results[`call:${call}`] = await attempt(() => host.call(call, {}));
  }
  await host.call('hatch.host.hello', { probe: 'report', results });
}

void probe();
mount(() => <Text>grant probe</Text>);
