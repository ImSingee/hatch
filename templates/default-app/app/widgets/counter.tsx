/**
 * The Counter widget on the Desk. It is a native widget (`runtime: 'native'`
 * in the manifest): the App's own bundle renders it on a surface of its own,
 * with the components of `@hatch/ui`. It reads the same backend as the App
 * and refetches when the Desk refreshes it.
 */
import { createClient } from '@connectrpc/connect';
import { createAppTransport } from '@hatch/app/native/rpc';
import { useWidgetRefresh, useWidgetUnits } from '@hatch/app/widget';
import { Button, IconPlus, If, Stack, Stat, Text, signal } from '@hatch/ui';
import { CounterService } from '../../gen/service_pb.ts';

const client = createClient(CounterService, createAppTransport());

export default function CounterWidget() {
  const count = signal<number | null>(null);
  const saving = signal(false);
  const failed = signal(false);
  const units = useWidgetUnits();

  // Keeps the last count on screen when a refetch fails.
  const load = async () => {
    try {
      count.set((await client.getCount({})).count);
      failed.set(false);
    } catch (cause) {
      failed.set(true);
      throw cause;
    }
  };
  void load().catch(() => {});
  // The Desk's refresh (this widget's or the whole Desk's) waits for it.
  useWidgetRefresh(load);

  const increment = async () => {
    saving.set(true);
    try {
      count.set((await client.increment({ amount: 1 })).count);
      failed.set(false);
    } catch {
      failed.set(true);
    } finally {
      saving.set(false);
    }
  };

  return (
    <Stack gap="sm" align="center" justify="center" grow>
      <Stat
        label="Count"
        value={count() === null ? (failed() ? '—' : '…') : String(count())}
      />
      <Button
        label="Increment"
        kind="primary"
        icon={IconPlus}
        loading={saving()}
        disabled={count() === null}
        onPress={increment}
      />
      <If when={failed()}>
        <Text tone="muted" size="sm">
          Could not reach the counter
        </Text>
      </If>
      {/* A taller card has room to say how big it is. */}
      <If when={(units()?.h ?? 0) >= 4}>
        <Text tone="muted" size="sm">
          {`${units()?.w ?? 0} × ${units()?.h ?? 0} on the Desk`}
        </Text>
      </If>
    </Stack>
  );
}
