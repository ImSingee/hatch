/**
 * Composers that offer mentions after an `@`; what they send is written to
 * the log line: the text, then each mention's id and place.
 */
import { Button, Composer, Page, Stack, Text, mount, signal } from '@hatch/ui';
import type { ComposerMention } from '@hatch/ui';

const APPS = [
  { id: 'a1', name: 'Seed Shelf', detail: '/seeds' },
  { id: 'a2', name: 'Watering', detail: '/water' },
  { id: 'a3', name: 'Bed Planner', detail: '/beds' },
];

function App() {
  const log = signal('');
  const state = signal<'ready' | 'loading' | 'failed'>('loading');
  const held = signal<ComposerMention[]>([]);
  const text = signal('');
  const write = (sent: string, mentions: ComposerMention[]) =>
    log.set(
      [sent, ...mentions.map(({ id, start }) => `${id}@${start}`)].join('|'),
    );
  return (
    <Page title="Mentions" scroll={false}>
      <Stack gap="md">
        <Text>{`log:${log()}`}</Text>
        <Text>{`held:${held()
          .map(({ id, start }) => `${id}@${start}`)
          .join(',')}`}</Text>
        <Composer
          label="Loading message"
          mentions={{ options: [], state: state() }}
          onSend={write}
        />
        <Button label="Fail" onPress={() => state.set('failed')} />
        <Composer
          label="Message"
          value={text()}
          onChange={text.set}
          mentions={{
            options: APPS,
            max: 2,
            value: held(),
            onChange: held.set,
          }}
          onSend={write}
        />
      </Stack>
    </Page>
  );
}

mount(App);
