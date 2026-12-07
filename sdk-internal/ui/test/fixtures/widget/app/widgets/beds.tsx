import {
  useWidgetRefresh,
  useWidgetSize,
  useWidgetUnits,
} from '@hatch/app/widget';
import { If, Stack, Text, signal } from '@hatch/ui';

/** A part that registers the widget's own refresh handler again. */
function Details(props: { reload: () => Promise<void> }) {
  useWidgetRefresh(props.reload);
  return <Text>details</Text>;
}

export default function BedsWidget() {
  const size = useWidgetSize();
  const units = useWidgetUnits();
  const refreshes = signal(0);
  const reload = async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The fixture's way to fail a refresh: a full-width card.
    if ((units()?.w ?? 0) >= 12) throw new Error('beds unavailable');
    refreshes.set(refreshes() + 1);
  };
  useWidgetRefresh(reload);
  return (
    <Stack gap="sm">
      <Text>Beds widget</Text>
      <Text>{`units ${units()?.w ?? '-'}x${units()?.h ?? '-'}`}</Text>
      <Text>{size() && size()!.width > 0 ? 'laid out' : 'not laid out'}</Text>
      <Text>{`refreshed ${refreshes()}`}</Text>
      {/* Narrow cards show the details, which share the handler. */}
      <If when={(units()?.w ?? 0) < 6}>
        <Details reload={reload} />
      </If>
    </Stack>
  );
}
