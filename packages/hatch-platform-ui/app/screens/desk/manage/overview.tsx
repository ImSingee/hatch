/** What an App is, as groups of its page: its name, address and icon, its
 * page for a phone's home screen and the theme it is drawn in. */
import { Text, View, effect, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Avatar,
  Button,
  Icon,
  IconAlertTriangle,
  IconButton,
  IconCheck,
  IconExternalLink,
  IconInfoCircle,
  IconPencil,
  IconRefresh,
  IconTrash,
  IconX,
  If,
  Switch,
  TextField,
  Toast,
} from '@hatch/ui';
import { IconFlask, IconPhotoUp } from '../icons';
import type { IconData } from '@hatch/ui';
import type {
  AppThemeChange,
  AppThemeSettings,
  ThemeChoice,
  ThemeSettings,
} from '../../../core/account';
import {
  MAX_APP_PICTURE_BYTES,
  SLUG_MAX_LENGTH,
  isSlug,
} from '../../../core/app-manage';
import type {
  AppManage,
  AppShortcut,
  ShortcutChange,
} from '../../../core/app-manage';
import { UiError } from '../../../core/errors';
import { errorText, isCancelled } from '../../context';
import { changeErrorText } from '../../managed-app';
import { pickedPicture, pictureFailed } from '../../picture';
import { createPicture } from '../../picture-state';
import { createRead } from '../../read';
import type { Read } from '../../read';
import { Fact, Group, GroupBlock, GroupCard, GroupFooter } from '../kit';
import { CopyValue, Rich, Words, stampText } from '../parts';
import { AccentOptions, ThemeOptions, accentText } from '../theme-options';
import { runs } from './shared';
import type { SectionProps } from './shared';

/** Something to know before the rest: an icon, a title and a line. */
export function Notice(props: {
  tone: 'neutral' | 'warning' | 'danger';
  icon: IconData;
  title?: string;
  text: string;
  links?: Readonly<Record<string, () => void>>;
}) {
  const ground = () =>
    props.tone === 'danger'
      ? 'bg-danger-tint'
      : props.tone === 'warning'
        ? 'bg-warning-tint'
        : 'bg-muted';
  return (
    <View
      class={`flex-row gap-3 self-stretch rounded-(--radius-lg) p-3.5 ${ground()}`}
      role="alert"
    >
      <Icon
        icon={props.icon}
        tone={props.tone === 'neutral' ? 'muted' : props.tone}
      />
      <View class="min-w-0 flex-1 gap-1">
        {props.title ? <Words strong>{props.title}</Words> : null}
        <Rich text={props.text} links={props.links} />
      </View>
    </View>
  );
}

export function CompatibilityNotice(props: Pick<SectionProps, 'ctx' | 'app'>) {
  const contract = () => {
    const now = props.app().compatibility;
    return now && !now.isLatest ? now : null;
  };
  const agent = () =>
    props.ctx.openHere(
      `/agent?appId=${encodeURIComponent(untracked(props.app).id)}`,
    );
  return (
    <If when={contract()}>
      {(now) => {
        const { version, latest, minimum, supported } = now();
        return supported ? (
          <Notice
            tone="warning"
            icon={IconRefresh}
            title={t('web.compatibility.available.title')}
            text={t('web.compatibility.available.body', { version, latest })}
            links={{ agent }}
          />
        ) : version > latest ? (
          <Notice
            tone="danger"
            icon={IconAlertTriangle}
            title={t('web.compatibility.platformUpdate.title')}
            text={t('web.compatibility.platformUpdate.body', {
              version,
              latest,
            })}
          />
        ) : (
          <Notice
            tone="danger"
            icon={IconAlertTriangle}
            title={t('web.compatibility.appUpdate.title')}
            text={t('web.compatibility.appUpdate.body', { version, minimum })}
            links={{ agent }}
          />
        );
      }}
    </If>
  );
}

/** What a test App is of, and when it goes. */
export function TestAppNotice(props: Pick<SectionProps, 'app'>) {
  return (
    <If when={props.app().test}>
      {(test) => (
        <Notice
          tone="neutral"
          icon={IconFlask}
          title={t('web.testApp.title')}
          text={t('web.testApp.body', {
            name: test().name,
            time: stampText(test().expiresAt),
          })}
        />
      )}
    </If>
  );
}

/** A picture with what changes it beside it. */
function PictureRow(props: {
  app: () => AppManage;
  src: string | null;
  hint: string;
  busy: 'upload' | 'remove' | 'other' | null;
  onUpload: () => void;
  /** `null`: it has none of its own. */
  onRemove: (() => void) | null;
}) {
  return (
    <View class="w-full min-w-0 flex-row items-center gap-3.5">
      <Avatar
        name={props.app().name}
        src={props.src ?? undefined}
        colorKey={props.app().id}
        shape="tile"
        size="lg"
        decorative
      />
      <View class="min-w-0 flex-1 gap-1.5">
        <View class="flex-row flex-wrap gap-2">
          <Button
            size="sm"
            icon={IconPhotoUp}
            label={t('web.appIcon.upload')}
            loading={props.busy === 'upload'}
            disabled={props.busy !== null}
            onPress={props.onUpload}
          />
          <If when={props.onRemove}>
            {(remove) => (
              <Button
                size="sm"
                kind="subtle"
                icon={IconTrash}
                label={t('web.common.remove')}
                loading={props.busy === 'remove'}
                disabled={props.busy !== null}
                onPress={() => untracked(remove)()}
              />
            )}
          </If>
        </View>
        <Words size="xs" tone="muted">
          {props.hint}
        </Words>
      </View>
    </View>
  );
}

function SlugValue(props: SectionProps) {
  const { ctx, app, managed } = props;
  const draft = signal<string | null>(null);
  const saving = signal(false);
  const save = async () => {
    const next = (untracked(draft) ?? '').trim();
    if (untracked(saving)) return;
    if (next === untracked(app).slug) {
      draft.set(null);
      return;
    }
    if (!isSlug(next)) {
      Toast.error(t('appDetails.address.invalid'));
      return;
    }
    saving.set(true);
    try {
      // Also after a failure: it may have changed all the same.
      await managed.requests
        .rename(untracked(app).id, next)
        .finally(managed.changed);
      Toast.success(t('web.appManage.slugChanged', { slug: next }));
      draft.set(null);
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(
          error instanceof UiError && error.code === 'conflict'
            ? t('appDetails.address.taken')
            : changeErrorText(error),
        );
    } finally {
      saving.set(false);
    }
  };
  const open = () =>
    void ctx.host
      .openUrl(
        `${ctx.instance.origin}/app/${encodeURIComponent(untracked(app).slug)}/embed/`,
      )
      .catch((error: unknown) => {
        if (!isCancelled(error)) Toast.error(errorText(error));
      });
  return (
    <If
      when={draft() !== null}
      else={
        <>
          <Words mono cut>
            {app().slug}
          </Words>
          <IconButton
            size="sm"
            icon={IconExternalLink}
            label={
              runs(app())
                ? t('web.appManage.openApp')
                : t('web.appManage.openBlocked')
            }
            disabled={!runs(app())}
            onPress={open}
          />
          <IconButton
            size="sm"
            icon={IconPencil}
            label={t('web.appManage.editSlug')}
            onPress={() => draft.set(untracked(app).slug)}
          />
        </>
      }
    >
      <View
        class="flex-row items-center gap-2"
        captureKeys={['Escape']}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          draft.set(null);
        }}
      >
        <View class="w-45">
          <TextField
            kind="code"
            label={t('web.appManage.slug')}
            labelHidden
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened to type here
            autoFocus
            value={draft() ?? ''}
            maxLength={SLUG_MAX_LENGTH}
            disabled={saving()}
            onChange={(value) => {
              if (untracked(draft) !== null) draft.set(value);
            }}
            onSubmit={() => void save()}
          />
        </View>
        <IconButton
          size="sm"
          icon={IconCheck}
          label={t('web.appManage.saveSlug')}
          disabled={saving()}
          onPress={() => void save()}
        />
        <IconButton
          size="sm"
          icon={IconX}
          label={t('web.common.cancel')}
          disabled={saving()}
          onPress={() => draft.set(null)}
        />
      </View>
    </If>
  );
}

export function OverviewGroup(
  props: SectionProps & { icon: () => string | null; onAgent: () => void },
) {
  const { ctx, app, managed } = props;
  const change = async (
    what: 'upload' | 'remove',
    work: () => Promise<boolean>,
  ) => {
    if (untracked(managed.busy)) return;
    managed.busy.set(`icon:${what}`);
    try {
      if (!(await work())) return;
      await managed.changed();
      Toast.success(
        what === 'upload' ? t('web.appIcon.updated') : t('web.appIcon.removed'),
      );
    } catch (error) {
      // Changed all the same, or elsewhere.
      void managed.changed();
      if (!isCancelled(error))
        pictureFailed(
          t('appDetails.icon.failed'),
          t('web.appIcon.hint'),
          error,
        );
    } finally {
      managed.busy.set(null);
    }
  };
  const upload = () =>
    change('upload', async () => {
      const picture = await pickedPicture(MAX_APP_PICTURE_BYTES);
      if (!picture) return false;
      await managed.requests.setIcon(untracked(app).id, picture);
      return true;
    });
  const remove = () =>
    change('remove', async () => {
      await managed.requests.clearIcon(untracked(app).id);
      return true;
    });
  const busy = () => {
    const now = managed.busy();
    if (now === null) return null;
    return now === 'icon:upload'
      ? 'upload'
      : now === 'icon:remove'
        ? 'remove'
        : 'other';
  };
  return (
    <Group title={t('web.appManage.section.overview')}>
      <GroupCard>
        <Fact label={t('web.common.name')}>
          <Words strong>{app().name}</Words>
        </Fact>
        <Fact label={t('web.appManage.slug')}>
          <SlugValue {...props} />
        </Fact>
        <Fact label={t('web.appManage.appId')}>
          <CopyValue ctx={ctx} value={app().id} />
        </Fact>
        <Fact label={t('web.appManage.icon')} stack>
          <PictureRow
            app={app}
            src={props.icon()}
            hint={t('web.appIcon.hint')}
            busy={busy()}
            onUpload={() => void upload()}
            onRemove={app().iconPath ? () => void remove() : null}
          />
        </Fact>
        <If when={app().updatedAt}>
          {(at) => (
            <Fact label={t('web.appManage.updated')} value={stampText(at())} />
          )}
        </If>
        <GroupFooter>
          <Rich
            size="sm"
            tone="muted"
            text={t('web.appManage.continueWithAgent')}
            links={{ agent: props.onAgent }}
          />
        </GroupFooter>
      </GroupCard>
    </Group>
  );
}

export function HomeScreenGroup(
  props: SectionProps & { read: Read<AppShortcut> },
) {
  const { ctx, app, read } = props;
  const { requests } = props.managed;
  const { id } = untracked(app);
  const picture = createPicture(
    () => read.value()?.picture ?? null,
    requests.shortcutPicture,
  );
  const busy = signal<ShortcutChange | 'upload' | null>(null);
  const run = async (
    what: ShortcutChange | 'upload',
    work: () => Promise<AppShortcut | null>,
    done: string | null,
  ) => {
    if (untracked(busy)) return;
    busy.set(what);
    try {
      const answer = await work();
      if (!answer) return;
      read.put(answer);
      if (done) Toast.success(done);
    } catch (error) {
      if (isCancelled(error)) return;
      if (what === 'upload')
        pictureFailed(
          t('appDetails.home.pictureFailed'),
          t('web.appShortcut.pictureHint'),
          error,
        );
      else Toast.error(t('appDetails.home.failed'), errorText(error));
      // Changed elsewhere, perhaps.
      void read.follow();
    } finally {
      busy.set(null);
    }
  };
  const change = (what: ShortcutChange, done: string | null = null) =>
    run(what, () => requests.changeShortcut(id, what), done);
  const turn = async (on: boolean) => {
    if (on) await change('enable');
    else if (
      await AlertDialog.confirm({
        title: t('web.appShortcut.disableTitle'),
        description: t('web.appShortcut.disableBody'),
        confirmLabel: t('web.appShortcut.disable'),
        destructive: true,
      })
    )
      await change('disable');
  };
  const rotate = async () => {
    if (
      await AlertDialog.confirm({
        title: t('web.appShortcut.rotateTitle'),
        description: t('web.appShortcut.rotateBody'),
        confirmLabel: t('web.appShortcut.rotate'),
        destructive: true,
      })
    )
      await change('rotate', t('web.appShortcut.rotated'));
  };
  const upload = () =>
    run(
      'upload',
      async () => {
        const picked = await pickedPicture(MAX_APP_PICTURE_BYTES);
        return picked ? requests.setShortcutPicture(id, picked) : null;
      },
      t('web.appShortcut.pictureUpdated'),
    );
  const open = (url: string) =>
    void ctx.host.openUrl(url).catch((error: unknown) => {
      if (!isCancelled(error))
        Toast.error(t('appDetails.home.openFailed'), errorText(error));
    });
  const pictureBusy = () => {
    const now = busy();
    if (now === null) return null;
    return now === 'upload'
      ? 'upload'
      : now === 'clearPicture'
        ? 'remove'
        : 'other';
  };
  return (
    <Group title={t('web.appManage.section.homeScreen')}>
      <GroupCard>
        <GroupBlock>
          <Words>{t('web.appShortcut.intro')}</Words>
          <If when={read.failed()}>
            {(error) => (
              <Words tone="danger" alert>
                {errorText(error())}
              </Words>
            )}
          </If>
        </GroupBlock>
        <Fact label={t('web.appShortcut.enabled')}>
          <Switch
            label={t('web.appShortcut.enabled')}
            labelHidden
            checked={
              busy() === 'enable' ||
              (busy() !== 'disable' && read.value()?.on === true)
            }
            disabled={read.value() === null || busy() !== null}
            onChange={(on) => void turn(on)}
          />
        </Fact>
        <If when={read.value()?.url}>
          {(url) => (
            <>
              <Fact label={t('web.appShortcut.address')} stack>
                <View class="min-w-0 gap-1.5 self-stretch">
                  <View class="min-w-0 flex-row items-center gap-2">
                    <CopyValue ctx={ctx} value={url()} />
                    <IconButton
                      size="sm"
                      icon={IconExternalLink}
                      label={t('web.appShortcut.open')}
                      onPress={() => open(untracked(url))}
                    />
                  </View>
                  <Words size="xs" tone="muted">
                    {t('web.appShortcut.addressHint')}
                  </Words>
                  <Button
                    size="sm"
                    icon={IconRefresh}
                    label={t('web.appShortcut.rotate')}
                    disabled={busy() !== null}
                    onPress={() => void rotate()}
                  />
                </View>
              </Fact>
              <Fact label={t('web.appShortcut.picture')} stack>
                <PictureRow
                  app={app}
                  src={picture()}
                  hint={t('web.appShortcut.pictureHint')}
                  busy={pictureBusy()}
                  onUpload={() => void upload()}
                  onRemove={
                    read.value()?.ownPicture
                      ? () =>
                          void change(
                            'clearPicture',
                            t('web.appShortcut.pictureRemoved'),
                          )
                      : null
                  }
                />
              </Fact>
            </>
          )}
        </If>
      </GroupCard>
    </Group>
  );
}

/** The card of "the same as Hatch"; no theme's id has a dot. */
const FOLLOW = 'platform.theme';

export function ThemeGroup(props: SectionProps) {
  const { ctx } = props;
  const { id } = untracked(props.app);
  const read = createRead(ctx, async (stop) => {
    const [own, platform, library] = await Promise.all([
      ctx.instance.appTheme(id, stop),
      ctx.instance.themeSettings(stop),
      ctx.instance.themes(stop),
    ]);
    return { own, platform, library };
  });
  let first = true;
  effect(() => {
    ctx.appThemes.changes();
    if (!first) void untracked(read.follow);
    first = false;
  });
  /** What is being saved: it shows already. */
  const saving = signal<AppThemeChange | null>(null);
  const save = async (change: AppThemeChange) => {
    if (untracked(saving)) return;
    saving.set(change);
    try {
      const own = await ctx.appThemes.change(id, change);
      const now = untracked(read.value);
      if (now) read.put({ ...now, own });
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('appearance.saveFailed'), errorText(error));
    } finally {
      saving.set(null);
    }
  };
  return (
    <Group title={t('web.appManage.section.theme')}>
      <GroupCard>
        <If
          when={read.value()}
          else={
            <GroupBlock>
              <If
                when={read.failed()}
                else={<Words tone="muted">{t('web.common.loading')}</Words>}
              >
                {(error) => (
                  <Words tone="danger" alert>
                    {errorText(error())}
                  </Words>
                )}
              </If>
            </GroupBlock>
          }
        >
          {(now) => (
            <ThemeChoices
              own={() => now().own}
              platform={() => now().platform}
              library={() => now().library}
              saving={saving}
              save={(change) => void save(change)}
            />
          )}
        </If>
      </GroupCard>
    </Group>
  );
}

/** What a block of choices is of. */
export function ChoiceHeading(props: { title: string; text: string }) {
  return (
    <View class="gap-0.5">
      <Text class="text-body font-heading text-foreground">{props.title}</Text>
      <Words tone="muted">{props.text}</Words>
    </View>
  );
}

function ThemeChoices(props: {
  own: () => AppThemeSettings;
  platform: () => ThemeSettings;
  library: () => readonly ThemeChoice[];
  saving: () => AppThemeChange | null;
  save: (change: AppThemeChange) => void;
}) {
  const { own, platform, library, saving, save } = props;
  const theme = () => {
    const change = saving();
    if (change === 'reset') return FOLLOW;
    if (change && 'theme' in change) return change.theme ?? FOLLOW;
    return own().chosenTheme?.id ?? FOLLOW;
  };
  const accent = () => {
    const change = saving();
    if (change === 'reset') return '';
    if (change && 'accent' in change) return change.accent ?? '';
    return own().chosenAccent;
  };
  const cards = () => {
    const hatch = platform().theme;
    return [
      ...(hatch
        ? [
            {
              key: FOLLOW,
              name: t('web.appTheme.theme.follow'),
              theme: hatch,
            },
          ]
        : []),
      ...library().map((one) => ({ key: one.id, theme: one })),
    ];
  };
  const none = () => {
    const chosen = own().chosenTheme;
    const { accents, accent: name, theme: hatch } = platform();
    return chosen?.valid
      ? { label: t('web.appearance.accent.theme'), color: chosen.primary }
      : {
          label: t('web.appTheme.accent.follow'),
          color:
            accents.find((one) => one.name === name)?.color ??
            hatch?.primary ??
            '#000000',
        };
  };
  return (
    <>
      <GroupBlock>
        <ChoiceHeading
          title={t('web.appTheme.theme.title')}
          text={t('web.appTheme.theme.description')}
        />
        <If when={own().chosenTheme?.valid === false}>
          <Notice
            tone="neutral"
            icon={IconInfoCircle}
            text={t('web.appTheme.theme.invalid', {
              name: own().chosenTheme?.name ?? '',
            })}
          />
        </If>
        <ThemeOptions
          label={t('web.appTheme.theme.title')}
          cards={cards()}
          chosen={theme()}
          disabled={saving() !== null}
          onChoose={(key) => save({ theme: key === FOLLOW ? null : key })}
        />
      </GroupBlock>
      <GroupBlock>
        <ChoiceHeading
          title={t('web.appearance.accent.title')}
          text={t('web.appTheme.accent.description')}
        />
        <If
          when={
            own().chosenAccent !== '' && own().chosenAccent !== own().accent
          }
        >
          <Notice
            tone="neutral"
            icon={IconInfoCircle}
            text={t('web.appTheme.accent.notDrawn', {
              accent: accentText(own().chosenAccent),
              theme: own().theme?.name ?? '',
            })}
          />
        </If>
        <AccentOptions
          label={t('web.appearance.accent.title')}
          accents={platform().accents}
          none={none()}
          chosen={accent()}
          disabled={saving() !== null}
          onChoose={(name) => save({ accent: name || null })}
        />
        <If when={own().chosenTheme !== null || own().chosenAccent !== ''}>
          <Button
            size="sm"
            label={t('web.appTheme.reset')}
            disabled={saving() !== null}
            onPress={() => save('reset')}
          />
        </If>
      </GroupBlock>
    </>
  );
}
