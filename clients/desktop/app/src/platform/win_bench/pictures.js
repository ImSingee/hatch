// An App that shows a picture it holds as bytes twice, as it shows a photo
// the user picked: on the left by a `blob:` address, on the right by `data:`.
import { target } from 'nsh:rt';
import { element, insert, prop, setup } from 'nsh:rt';
import { mount } from 'nsh';

target?.('0.12.0');
setup(
  null,
  null,
  'light',
  null,
  '{"id":"com.example.pictures","name":"pictures"}',
);

const RED =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==';
const GREEN =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR4nGNg+M8AQhAKABvyA/1tVLjHAAAAAElFTkSuQmCC';

mount(() => {
  const row = element('view');
  prop(row, 'class', 'flex-1 flex-row');
  const bytes = Uint8Array.from(atob(RED), (c) => c.charCodeAt(0));
  const blob = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
  for (const uri of [blob, `data:image/png;base64,${GREEN}`]) {
    const image = element('image');
    prop(image, 'class', 'flex-1');
    prop(image, 'resizeMode', 'stretch');
    prop(image, 'src', uri);
    insert(row, image);
  }
  return row;
});
