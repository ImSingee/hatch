/** The model catalog: how old it is, looking for a newer one, and where it
 * comes from. */
import { untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Card,
  Dialog,
  IconButton,
  IconSettings,
  If,
  Stack,
  Switch,
  Text,
  TextField,
  Toast,
  signal,
} from '@hatch/ui';
import { MAX_BASE_URL } from '../core/providers';
import type { CatalogStatus, ProviderRequests } from '../core/providers';
import { agoText, errorText, isCancelled } from './context';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';
import { CatalogBar } from './desk/CatalogBar';
import { OnDesk } from './OnDesk';
import { numberText } from './provider-parts';
import { ReadPart } from './ReadPart';
import type { Read } from './read';
import { SaveLine } from './SaveLine';
import { createSetting } from './setting';

const line = (status: CatalogStatus) =>
  [
    status.modelCount === 1
      ? t('providers.catalog.models.one')
      : t('providers.catalog.models.other', {
          count: numberText(status.modelCount),
        }),
    status.checkedAt &&
      t('providers.catalog.checked', { time: agoText(status.checkedAt) }),
    status.autoUpdate
      ? t('providers.catalog.autoOn')
      : t('providers.catalog.autoOff'),
  ]
    .filter((part) => part)
    .join(' · ');

const validSource = (typed: string) => {
  const url = typed.trim();
  if (!url) return true;
  try {
    return url.length <= MAX_BASE_URL && new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
};

export function ModelCatalog(props: {
  ctx: Ctx;
  requests: ProviderRequests;
  read: Read<CatalogStatus>;
  /** Models may have other names and sizes now, and other providers be known. */
  onChanged: () => void;
}) {
  const { read, requests } = props;
  const checking = signal(false);
  const open = signal(false);
  const check = async () => {
    if (untracked(checking)) return;
    checking.set(true);
    try {
      const { outcome, status } = await requests.refreshCatalog();
      read.put(status);
      if (outcome === 'failed')
        Toast.error(
          t('providers.catalog.checkFailed'),
          status.lastError ?? undefined,
        );
      else {
        Toast.success(
          outcome === 'updated'
            ? t('providers.catalog.checkUpdated')
            : t('providers.catalog.checkUnchanged'),
        );
        // Also when it found nothing newer: the instance takes up a catalog
        // that another check brought.
        props.onChanged();
      }
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('providers.catalog.checkFailed'), errorText(error));
    } finally {
      checking.set(false);
    }
  };
  return (
    <>
      <OnDesk
        desk={() => (
          <If when={read.value()}>
            {(status) => (
              <CatalogBar
                status={status()}
                line={line(status())}
                checking={checking()}
                onCheck={() => void check()}
                settings={() => (
                  <CatalogFields
                    ctx={props.ctx}
                    requests={requests}
                    read={read}
                  />
                )}
              />
            )}
          </If>
        )}
        else={() => (
          <ReadPart
            title={t('providers.catalog.title')}
            description={t('providers.catalog.description')}
            actions={
              <>
                <Button
                  size="sm"
                  label={t('providers.catalog.check')}
                  loading={checking()}
                  onPress={() => void check()}
                />
                <IconButton
                  icon={IconSettings}
                  label={t('providers.catalog.settings')}
                  disabled={read.value() === null}
                  onPress={() => open.set(true)}
                />
              </>
            }
            read={read}
            failedTitle={t('providers.catalog.loadFailed')}
          >
            {(status) => (
              <Card padding="md">
                <Stack gap="xs" align="stretch">
                  <Text weight="strong">
                    {t('providers.catalog.updated', {
                      when: agoText(status().changedAt),
                    })}
                  </Text>
                  <Text size="sm" tone="muted">
                    {line(status())}
                  </Text>
                  <If when={status().lastError}>
                    {(error) => (
                      <Text size="sm" tone="danger">
                        {t('providers.catalog.lastError', { error: error() })}
                      </Text>
                    )}
                  </If>
                </Stack>
              </Card>
            )}
          </ReadPart>
        )}
      />
      <CatalogSettings
        ctx={props.ctx}
        requests={requests}
        read={read}
        open={open()}
        onClose={() => open.set(false)}
      />
    </>
  );
}

function CatalogSettings(props: {
  ctx: Ctx;
  requests: ProviderRequests;
  read: Read<CatalogStatus>;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={t('providers.catalog.settings')}
    >
      <CatalogFields {...props} />
    </Dialog>
  );
}

function CatalogFields(props: {
  ctx: Ctx;
  requests: ProviderRequests;
  read: Read<CatalogStatus>;
}) {
  const { read, requests } = props;
  const windows = DeskModeContext();
  const switching = signal<boolean | null>(null);
  const setAuto = async (autoUpdate: boolean) => {
    if (untracked(switching) !== null) return;
    switching.set(autoUpdate);
    try {
      read.put(await requests.setCatalog({ autoUpdate }));
      if (untracked(windows)) Toast.success(t('web.providers.catalog.saved'));
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('providers.catalog.saveFailed'), errorText(error));
    } finally {
      switching.set(null);
    }
  };
  const source = createSetting<string>(props.ctx, {
    saved: () => read.value()?.sourceUrl ?? null,
    save: async (value) => {
      read.put(await requests.setCatalog({ sourceUrl: value.trim() }));
    },
    failedTitle: () => t('providers.catalog.saveFailed'),
    same: (one, other) => one.trim() === other.trim(),
  });
  const valid = () => validSource(source.value() ?? '');
  return (
    <Stack gap="lg" align="stretch">
      <Switch
        label={t('providers.catalog.auto')}
        description={t('providers.catalog.autoDescription')}
        checked={switching() ?? read.value()?.autoUpdate === true}
        disabled={switching() !== null}
        onChange={(on) => void setAuto(on)}
      />
      <TextField
        kind="url"
        label={t('providers.catalog.source')}
        description={t('providers.catalog.sourceDescription')}
        placeholder={read.value()?.effectiveSourceUrl}
        value={source.value() ?? ''}
        onChange={source.edit}
        onSubmit={() => {
          if (untracked(valid)) void source.save();
        }}
        error={
          valid()
            ? undefined
            : t('providers.catalog.sourceInvalid', { max: MAX_BASE_URL })
        }
      />
      <SaveLine
        setting={source}
        label={t('providers.catalog.saveSource')}
        invalid={!valid()}
        done={t('web.providers.catalog.saved')}
      />
    </Stack>
  );
}
