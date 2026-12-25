// The platform UI's part: a yellow header over surfaces with round corners,
// side by side, and a red dialog over them all. `strip`: a surface that clips
// nothing, under a strip of the same parent, as the Apps screen has it.
import { target } from 'nsh:rt';
import { append, component, element, insert, prop, setup } from 'nsh:rt';
import { host, mount, nativeComponent, signal } from 'nsh';
import { Dialog } from 'nsh/base';

target?.('0.11.0');
setup(null, null, null, null, '{"id":"com.example.outer","name":"outer"}');

const Surface = nativeComponent('HatchAppSurface', { props: ['viewId'] });

mount(() => {
  const views = signal(['v1']);
  const open = signal(false);
  const strip = signal(false);
  host.on('views', (v) => views.set(v));
  host.on('dialog', (o) => open.set(o));
  host.on('strip', (s) => strip.set(s));
  const say = (what) => host.post('said', what);

  const root = element('view');
  prop(root, 'class', 'flex-1');
  prop(root, 'style', { backgroundColor: '#ffffff' });
  const header = element('view');
  prop(header, 'style', { height: 60, backgroundColor: '#ffff00' });
  prop(header, 'onPress', () => say('header'));
  prop(header, 'onFileDrop', (e) => say(`files ${e.uris.length}`));
  append(root, header);
  const row = element('view');
  prop(row, 'style', { flex: 1, flexDirection: 'row' });
  const style = {
    flex: 1,
    margin: 40,
    borderRadius: 40,
    overflow: 'hidden',
  };
  insert(row, () => {
    if (!strip())
      return views().map((viewId) => component(Surface, { viewId, style }));
    const pane = element('view');
    prop(pane, 'style', { flex: 1 });
    const bar = element('view');
    prop(bar, 'style', { height: 40, backgroundColor: '#00ffff' });
    prop(bar, 'onPress', () => say('strip'));
    insert(pane, [
      bar,
      ...views().map((viewId) =>
        component(Surface, { viewId, style: { flex: 1 }, focusable: true }),
      ),
    ]);
    return pane;
  });
  append(root, row);
  insert(root, [
    component(Dialog, {
      get open() {
        return open();
      },
      onOpenChange: (e) => {
        open.set(e.open);
        say(e.open ? 'opened' : 'closed');
      },
      backdropClass: 'bg-black/50',
      class: 'm-auto w-80 h-40',
      get children() {
        const box = element('view');
        prop(box, 'style', {
          width: 320,
          height: 160,
          backgroundColor: '#ff0000',
        });
        prop(box, 'onPress', () => say('dialog'));
        return box;
      },
    }),
  ]);
  return root;
});
