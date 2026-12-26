/**
 * Composers in each state, named by their label; what they send and stop
 * is written to the log line, after the composer's label.
 */
import {
  Button,
  Composer,
  If,
  Page,
  Stack,
  Text,
  mount,
  signal,
} from '@hatch/ui';
import type { Attachment } from '@hatch/ui';

function App() {
  const log = signal<string[]>([]);
  const add = (line: string) => log.set([...log(), line]);
  const attachments = signal<Attachment[]>([
    { id: 'a1', name: 'plan.pdf', progress: 0.5 },
  ]);
  // The slow composer's sends wait until "Deliver" is pressed.
  const deliver = signal<(() => void) | null>(null);
  // The leaving composer goes away when "Leave" is pressed.
  const staying = signal(true);
  return (
    <Page title="Composers">
      <Stack gap="md">
        <Text>{`log:${log().join('|')}`}</Text>
        <Composer label="Message" onSend={(text) => add(`plain:${text}`)} />
        <Composer
          label="Running message"
          running
          onStop={() => add('running:stop')}
          onSend={(text) => add(`running:${text}`)}
        />
        <Composer
          label="Queued message"
          running
          sendWhileRunning
          onStop={() => add('queued:stop')}
          onSend={(text) => add(`queued:${text}`)}
        />
        <Composer
          label="Upload message"
          attachments={attachments()}
          onRemoveAttachment={(id) =>
            attachments.set(attachments().filter((item) => item.id !== id))
          }
          onSend={(text) => add(`upload:${text}`)}
        />
        <Button
          label="Finish upload"
          onPress={() => attachments.set([{ id: 'a1', name: 'plan.pdf' }])}
        />
        <Composer
          label="Locked message"
          disabled
          running
          onStop={() => add('locked:stop')}
          attachments={[{ id: 'a2', name: 'map.png' }]}
          onRemoveAttachment={(id) => add(`locked:remove:${id}`)}
          onSend={(text) => add(`locked:${text}`)}
        />
        <Composer
          label="Slow message"
          onSend={(text) =>
            new Promise<void>((resolve) => {
              deliver.set(() => {
                add(`slow:${text}`);
                resolve();
              });
            })
          }
        />
        <Button label="Deliver" onPress={() => deliver()?.()} />
        <Composer
          label="Kept message"
          onSend={(text) => {
            add(`kept:${text}`);
            return false;
          }}
        />
        <If when={staying()}>
          <Composer
            label="Leaving message"
            onSend={(text) => add(`leaving:${text}`)}
          />
        </If>
        <Button label="Leave" onPress={() => staying.set(false)} />
      </Stack>
    </Page>
  );
}

mount(App);
