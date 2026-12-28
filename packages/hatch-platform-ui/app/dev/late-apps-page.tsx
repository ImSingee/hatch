/** `web.tsx` in a page of the instance where the file of the Apps section
 * does not arrive (`web.test.tsx`). */
import './page-around';
import { mount } from '@hatch/ui';
import { connectHost } from '../host/bridge';
import { lazy, lazyScreens } from '../screens/lazy-screens';
import { Root } from '../screens/Root';
import type { Screens } from '../screens/screens';

const Apps: Screens['Apps'] = lazy(() => new Promise<never>(() => undefined));

mount(() => <Root connect={connectHost} screens={{ ...lazyScreens, Apps }} />);
