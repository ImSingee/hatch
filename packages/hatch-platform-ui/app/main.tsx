/**
 * The platform UI as a native host embeds it: the host answers the
 * `hatch.host.*` calls (`host/contract.ts`, `docs/platform-ui-host.md`).
 */
import { mount } from '@hatch/ui';
import { connectHost } from './host/bridge';
import { loadPhoneFonts } from './phone-fonts';
import { allScreens } from './screens/all-screens';
import { Root } from './screens/Root';

loadPhoneFonts();

mount(() => <Root connect={connectHost} screens={allScreens} />);
