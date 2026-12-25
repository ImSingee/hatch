// An App that fills its window with a color and says what it hears.
import { target } from 'nsh:rt';
import { bindProp, element, prop, setup } from 'nsh:rt';
import { host, mount, signal } from 'nsh';

target?.('0.11.0');
setup(null, null, null, null, '{"id":"com.example.inner","name":"inner"}');

mount(() => {
  const color = signal('#0000ff');
  host.on('color', (c) => color.set(c));
  const say = (what) => host.post('said', what);
  host.on('say', say);
  const view = element('view');
  prop(view, 'class', 'flex-1');
  const top = signal(0);
  host.on('top', (y) => top.set(y));
  bindProp(view, 'style', () => ({ backgroundColor: color(), marginTop: top() }));
  const focusable = signal(true);
  host.on('focusable', (f) => focusable.set(f));
  bindProp(view, 'focusable', focusable);
  const captures = signal('none');
  host.on('captures', (keys) => captures.set(keys));
  bindProp(view, 'captureKeys', captures);
  prop(view, 'accessibilityLabel', 'Leaf');
  prop(view, 'onPress', () => say('press'));
  prop(view, 'onMouseEnter', () => say('in'));
  prop(view, 'onMouseLeave', () => say('out'));
  prop(view, 'onWheel', () => say('wheel'));
  prop(view, 'onFileDrop', (e) => say(`files ${e.uris.length}`));
  prop(view, 'onFocus', () => say('focus'));
  prop(view, 'onBlur', () => say('blur'));
  prop(view, 'onKeyDown', (e) => say(`key ${e.key}`));
  return view;
});
