/**
 * An App that shows a picture of its package only once the host answers
 * (`hatch.theme.get`), and says whether it could read it
 * (`hatch.data.events`): what a running App can still read after its App's
 * next build opened.
 */
import { host, Image, mount, signal, Text, View } from 'nsh';
import leaf from './leaf.png';

const shown = signal(false);
const said = (read: boolean) =>
  void host.call('hatch.data.events', { table: String(read), since: 0 });

mount(() => (
  <View style={{ flex: 1 }}>
    <Text>late asset</Text>
    {() =>
      shown() ? (
        <Image
          source={leaf}
          style={{ width: 80, height: 80 }}
          onLoad={() => said(true)}
          onError={() => said(false)}
        />
      ) : null
    }
  </View>
));
void host.call('hatch.theme.get', {}).then(() => shown.set(true));
