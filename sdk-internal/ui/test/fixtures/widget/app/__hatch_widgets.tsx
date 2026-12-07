// As the build generates it (`nativeWidgetRegistry` in
// `src/app-build/native.ts`) for this fixture's manifest.
import { widgetHost } from '@hatch/app/widget';
import { registerWidgets } from '@hatch/ui/surfaces';
import Widget0 from './widgets/beds.tsx';

registerWidgets(
  {
    ['beds']: Widget0,
  },
  widgetHost,
);
