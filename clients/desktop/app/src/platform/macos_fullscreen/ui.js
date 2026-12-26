// The platform UI's part: a header with a popover, over the surface of the
// App. From `swap` on, each time the width crosses 960 points it makes
// another surface under another id, as the UI's list beside its page does.
import { target } from 'nsh:rt';
import { append, component, element, insert, prop, setup } from 'nsh:rt';
import { host, mount, nativeComponent, signal } from 'nsh';
import { Popover } from 'nsh/base';

target?.('0.11.0');
setup(null, null, null, null, '{"id":"com.example.ui","name":"ui"}');

const Surface = nativeComponent('HatchAppSurface', { props: ['viewId'] });

mount(() => {
  const views = signal(['v1']);
  const popover = signal(false);
  const say = (what) => host.post('said', what);
  let made = 1;
  const another = () => views.set([`v${++made}`]);
  let swaps = false;
  let wide = false;
  host.on('views', (v) => views.set(v));
  host.on('another', another);
  host.on('swap', () => (swaps = true));
  host.on('popover', (o) => popover.set(o));

  const root = element('view');
  prop(root, 'style', { flex: 1, backgroundColor: '#ffffff' });
  prop(root, 'onLayout', (e) => {
    const now = e.bounds.size.width >= 960;
    if (now === wide) return;
    wide = now;
    if (swaps) another();
  });
  const header = element('view');
  prop(header, 'style', { height: 60, backgroundColor: '#ffff00' });
  prop(header, 'onPress', () => say('header'));
  insert(header, [
    component(Popover, {
      get open() {
        return popover();
      },
      closeOnPressOutside: false,
      onOpenChange: (e) => popover.set(e.open),
      get trigger() {
        const at = element('view');
        prop(at, 'style', { width: 10, height: 10 });
        return at;
      },
      get children() {
        const box = element('view');
        prop(box, 'style', { width: 200, height: 90 });
        prop(box, 'onPress', () => say('popover'));
        return box;
      },
    }),
  ]);
  append(root, header);
  const page = element('view');
  prop(page, 'style', { flex: 1 });
  insert(page, () =>
    views().map((viewId) =>
      component(Surface, {
        viewId,
        style: { flex: 1, margin: 40 },
        onLayout: () => say(`laid ${viewId}`),
      }),
    ),
  );
  append(root, page);
  return root;
});
