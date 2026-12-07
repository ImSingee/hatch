/**
 * The dev harness: the platform UI with a mock host that signs in to the
 * instance `pnpm platform-ui:sign-in` wrote down (`dev/instance.gen.ts`).
 * Run it with `nsh run app/dev.tsx` (see `docs/platform-ui-host.md`).
 */
import { mount } from '@hatch/ui';
import { mockHost } from './dev/mock-host';
import { Root } from './screens/Root';

mount(() => <Root connect={async () => mockHost()} />);
