/** What the sheet of the announcements shows (`Announcements.tsx`): their
 * whole texts. */
import { t } from 'nsh/i18n';
import { Button, Each, Heading, Stack, Toast } from '@hatch/ui';
import { MarkdownDocument, WrapLabelsContext } from '@hatch/ui/surfaces';
import { announcementText, isWebLink } from '../core/announcements';
import type { HostAnnouncement } from '../host/contract';
import type { Languages, Links } from './Announcements';
import { errorText, isCancelled } from './context';

/** Opens a link of an announcement: a web page, and nothing else. */
function open(props: Links, url: string): void {
  if (!isWebLink(url)) return;
  props.openUrl(url).catch((error: unknown) => {
    if (!isCancelled(error))
      Toast.error(t('announcements.linkFailed'), errorText(error));
  });
}

/** One announcement in the sheet: its title, its Markdown and its links. */
function Announcement(
  props: Links & Languages & { announcement: () => HostAnnouncement },
) {
  return (
    <Stack gap="sm">
      <Heading level={3}>
        {announcementText(props.announcement().title, props.languages())}
      </Heading>
      <MarkdownDocument onLinkPress={(href) => open(props, href)}>
        {announcementText(props.announcement().body, props.languages())}
      </MarkdownDocument>
      <Each of={props.announcement().actions}>
        {(action) => (
          // The whole label: the protocol allows more than one line.
          <WrapLabelsContext.Provider value>
            <Button
              fullWidth
              label={announcementText(action().label, props.languages())}
              onPress={() => open(props, action().url)}
            />
          </WrapLabelsContext.Provider>
        )}
      </Each>
    </Stack>
  );
}

export function AnnouncementTexts(
  props: Links &
    Languages & { announcements: () => readonly HostAnnouncement[] },
) {
  return (
    <Stack gap="xl">
      <Each of={props.announcements()} key={(item) => item.id}>
        {(item) => (
          <Announcement
            announcement={item}
            languages={props.languages}
            openUrl={props.openUrl}
          />
        )}
      </Each>
    </Stack>
  );
}
