/** The platform UI in a page of the instance (`docs/web-ui.md`): `main.tsx`,
 * with the screens loaded as they are shown. */
import { UrlScheme } from 'nsh';
import { mount } from '@hatch/ui';
import { connectHost } from './host/bridge';
import { lazyScreens, loadScreens } from './screens/lazy-screens';
import { Root } from './screens/Root';

void loadScreens(UrlScheme.url() ?? null);

mount(() => <Root connect={connectHost} screens={lazyScreens} />);
