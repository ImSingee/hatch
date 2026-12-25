// An App that says what it hears, opens a dialog and a popover of its own,
// fills the screen, and hangs when it is told to.
import { target } from 'nsh:rt';
import { append, component, element, insert, prop, setup } from 'nsh:rt';
import { host, mount, signal } from 'nsh';
import { Dialog, Popover } from 'nsh/base';

target?.('0.11.0');
setup(null, null, null, null, '{"id":"com.example.notes","name":"notes"}');

mount(() => {
  const open = signal(false);
  const popover = signal(false);
  const say = (what) => host.post('said', what);
  let active = false;
  host.on('hatch.fullscreen', (e) => (active = e.active));
  host.on('enter', async () => {
    await host.call('enter');
    say(`entered, active: ${active}`);
  });
  host.on('dialog', (o) => open.set(o));
  host.on('popover', (o) => popover.set(o));
  host.on('hang', () => {
    for (;;);
  });
  const input = (on, style) => {
    const field = element('input');
    let ref;
    prop(field, 'ref', (r) => (ref = r));
    prop(field, 'defaultValue', 'abcd');
    prop(field, 'style', style);
    host.on(on, () => ref?.focus());
    return field;
  };
  const view = element('view');
  prop(view, 'style', { flex: 1, backgroundColor: '#0000ff' });
  prop(view, 'focusable', true);
  prop(view, 'onPress', () => say('press'));
  append(view, input('focus', { width: 100, height: 24 }));
  insert(view, [
    component(Popover, {
      get open() {
        return popover();
      },
      closeOnPressOutside: false,
      onOpenChange: (e) => popover.set(e.open),
      style: { position: 'absolute', top: 0, left: '50%' },
      get trigger() {
        const at = element('view');
        prop(at, 'style', { width: 10, height: 10 });
        return at;
      },
      get children() {
        const box = element('view');
        prop(box, 'style', { width: 300, height: 90 });
        prop(box, 'onPress', () => say('popover'));
        append(box, input('focus popover', { width: 100, height: 24 }));
        return box;
      },
    }),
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
