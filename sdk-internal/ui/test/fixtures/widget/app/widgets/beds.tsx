import {
  useWidgetRefresh,
  useWidgetSize,
  useWidgetUnits,
} from '@hatch/app/widget';
import { Stack, Text, signal } from '@hatch/ui';

export default function BedsWidget() {
  const size = useWidgetSize();
  const units = useWidgetUnits();
  const refreshes = signal(0);
  useWidgetRefresh(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The fixture's way to fail a refresh: a full-width card.
    if ((units()?.w ?? 0) >= 12) throw new Error('beds unavailable');
    refreshes.set(refreshes() + 1);
  });
  return (
    <Stack gap="sm">
      <Text>Beds widget</Text>
      <Text>{`units ${units()?.w ?? '-'}x${units()?.h ?? '-'}`}</Text>
      <Text>{size() && size()!.width > 0 ? 'laid out' : 'not laid out'}</Text>
      <Text>{`refreshed ${refreshes()}`}</Text>
    </Stack>
  );
}
