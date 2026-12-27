/** The platform UI in a page of the instance (`docs/web-ui.md`): `main.tsx`,
 * with the screens loaded as they are shown. */
import { UrlScheme } from 'nsh';
import { mount } from '@hatch/ui';
import { linkTarget } from './core/links';
import { screenPath } from './core/pages';
import { connectHost } from './host/bridge';
import { lazyScreens, loadScreens } from './screens/lazy-screens';
import { Root } from './screens/Root';

const address = UrlScheme.url();
void loadScreens(
  address ? linkTarget(screenPath(address), new URL(address).origin) : null,
);

mount(() => <Root connect={connectHost} screens={lazyScreens} />);
