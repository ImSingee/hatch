/**
 * A composer that sends in one of two ways while the Agent works, and the
 * field that changes a message already written; what they send is written to
 * the log line.
 */
import { Button, Composer, Page, Stack, Text, mount, signal } from '@hatch/ui';
import { MentionField } from '@hatch/ui/surfaces';
import type { ComposerMention } from '@hatch/ui';

const APPS = [
  { id: 'a1', name: 'Seed Shelf', detail: '/seeds' },
  { id: 'a2', name: 'Watering', detail: '/water' },
];

function App() {
  const log = signal('');
  const running = signal(false);
  const words = signal('Ask @Seed Shelf');
  const mentions = signal<ComposerMention[]>([
    { id: 'a1', name: 'Seed Shelf', start: 4 },
  ]);
  const kept = () =>
    mentions()
      .map(({ id, start }) => `${id}@${start}`)
      .join(',');
  return (
    <Page title="Busy" scroll={false}>
      <Stack gap="md">
        <Text>{`log:${log()}`}</Text>
        <Text>{`kept:${kept()}`}</Text>
        <Button label="Work" onPress={() => running.set(true)} />
        <Composer
          label="Message"
          running={running()}
          sendWhileRunning
          mentions={{ options: APPS }}
          onSend={(text) => log.set(`own:${text}`)}
          onSendOther={(text) => log.set(`other:${text}`)}
        />
        <MentionField
          label="Written message"
          value={words()}
          onChange={words.set}
          mentions={{
            options: APPS,
            value: mentions(),
            onChange: mentions.set,
          }}
          onSubmit={() => log.set(`saved:${words()}`)}
          maxLength={40}
        />
      </Stack>
    </Page>
  );
}

mount(App);
