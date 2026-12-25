// An App that says what it hears, opens a dialog of its own, and hangs when
// it is told to.
import { target } from 'nsh:rt';
import { component, element, insert, prop, setup } from 'nsh:rt';
import { host, mount, signal } from 'nsh';
import { Dialog } from 'nsh/base';

target?.('0.11.0');
setup(null, null, null, null, '{"id":"com.example.notes","name":"notes"}');

mount(() => {
  const open = signal(false);
  const say = (what) => host.post('said', what);
  host.on('dialog', (o) => open.set(o));
  host.on('hang', () => {
    for (;;);
  });
  const view = element('view');
  prop(view, 'style', { flex: 1, backgroundColor: '#0000ff' });
  prop(view, 'focusable', true);
  prop(view, 'onPress', () => say('press'));
  insert(view, [
    component(Dialog, {
      get open() {
        return open();
      },
      onOpenChange: (e) => {
        open.set(e.open);
        say(e.open ? 'opened' : 'closed');
      },
      class: 'm-auto w-80 h-40',
      get children() {
        const box = element('view');
        prop(box, 'style', { width: 320, height: 160 });
        prop(box, 'onPress', () => say('dialog'));
        return box;
      },
    }),
  ]);
  say('started');
  return view;
});
