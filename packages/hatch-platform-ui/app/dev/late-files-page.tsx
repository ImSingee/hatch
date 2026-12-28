/** `web.tsx` in a page of the instance where the files of the pages under an
 * App do not arrive (`web.test.tsx`). */
import './page-around';
import { mount } from '@hatch/ui';
import { connectHost } from '../host/bridge';
import { lazy, lazyScreens } from '../screens/lazy-screens';
import { Root } from '../screens/Root';
import type { Screens } from '../screens/screens';

const late = () => new Promise<never>(() => undefined);
const Tasks: Screens['Tasks'] = lazy(late);
const AppPart: Screens['AppPart'] = lazy(late);

mount(() => (
  <Root connect={connectHost} screens={{ ...lazyScreens, AppPart, Tasks }} />
));
