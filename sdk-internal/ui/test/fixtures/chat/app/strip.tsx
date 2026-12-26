import { mount, signal } from 'nsh';
import { AttachmentStrip, Button, Page, Stack } from '@hatch/ui';
import type { Attachment } from '@hatch/ui';

function App() {
  const attachments = signal<Attachment[]>(
    Array.from({ length: 6 }, (_, index) => ({
      id: `f${index}`,
      name: `file-${index}.txt`,
      progress: 0.5,
    })),
  );
  const fail = (id: string) =>
    attachments.set(
      attachments().map((attachment) =>
        attachment.id === id
          ? {
              id,
              name: attachment.name,
              error: 'Copy this file from the network to your computer first',
            }
          : attachment,
      ),
    );
  return (
    <Page title="Attachments">
      <Stack gap="md">
        <AttachmentStrip attachments={attachments()} />
        <Button label="Fail the last" onPress={() => fail('f5')} />
        <Button label="Fail the first" onPress={() => fail('f0')} />
      </Stack>
    </Page>
  );
}

mount(App);
