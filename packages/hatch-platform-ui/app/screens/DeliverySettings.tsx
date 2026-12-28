/**
 * The settings of notifications: push on this device, where a host has it,
 * and what the instance does with every notification: destinations, groups,
 * routes, response routes, channels and the keys iOS pushes are signed with.
 */
import { t } from 'nsh/i18n';
import { IconButton, IconRefresh, Page, Section, Stack } from '@hatch/ui';
import { deliveryRequests } from '../core/notification-settings';
import { browser } from '../host/browser';
import type { Ctx } from './context';
import { Channels } from './delivery-channels';
import { Destinations, Groups } from './delivery-destinations';
import { PushKeys } from './delivery-keys';
import { createDeliveryControl } from './delivery-parts';
import { ResponseRoutes, Routes } from './delivery-routes';
import { PushSettings, pushUnavailable } from './NotificationSettings';
import { createRead } from './read';
import { ReadBody } from './ReadPart';
import { createRowWork } from './work';

export function DeliverySettings(props: { ctx: Ctx }) {
  const { ctx } = props;
  const { push } = ctx.host;
  const requests = deliveryRequests(ctx.instance);
  const read = createRead(ctx, requests.read);
  const control = createDeliveryControl(ctx, requests, read, createRowWork());
  return (
    <Page
      title={t('notifications.settings.title')}
      width="narrow"
      onRefresh={read.refresh}
      actions={
        <IconButton
          icon={IconRefresh}
          label={t('app.refresh')}
          disabled={read.asked()}
          onPress={() => void read.refresh()}
        />
      }
    >
      <Stack gap="xl" align="stretch">
        {push ? (
          <PushSettings
            ctx={ctx}
            push={push}
            onChanged={() => void read.follow()}
            beside={read}
          />
        ) : browser ? null : (
          <Section
            title={pushUnavailable().title}
            description={pushUnavailable().description}
          />
        )}
        <ReadBody read={read} failedTitle={t('delivery.loadFailed')}>
          {(value) => (
            <Stack gap="xl" align="stretch">
              <Destinations control={control} value={value} />
              <Groups control={control} value={value} />
              <Routes control={control} value={value} />
              <ResponseRoutes control={control} value={value} />
              <Channels control={control} value={value} />
              <PushKeys control={control} value={value} />
            </Stack>
          )}
        </ReadBody>
      </Stack>
    </Page>
  );
}
