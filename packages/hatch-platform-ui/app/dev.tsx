/**
 * The dev harness: the platform UI with a mock host that keeps instances
 * and signs in to them as a native host does (`dev/harness.ts`). It starts
 * with the instance `pnpm platform-ui:sign-in` wrote down
 * (`dev/instance.gen.ts`), if any, else with the instance picker. Run it
 * with `nsh run app/dev.tsx` (see `docs/platform-ui-host.md`).
 */
import { untracked } from 'nsh';
import { Each, mount } from '@hatch/ui';
import { createHarness } from './dev/harness';
import { DEV_INSTANCE } from './dev/instance.gen';
import { mockHost } from './dev/mock-host';
import { allScreens } from './screens/all-screens';
import { Root } from './screens/Root';

const harness = createHarness(DEV_INSTANCE);

mount(() => (
  // A new engine for each start: the UI is built again, as a host runs a
  // new engine to switch instance or to show the picker.
  <Each of={[harness.generation()]}>
    {() =>
      untracked(() => (
        <Root
          screens={allScreens}
          connect={async () => {
            await harness.loaded;
            return mockHost(harness, harness.engine());
          }}
        />
      ))
    }
  </Each>
));
