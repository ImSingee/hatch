/**
 * The native host, over `hatch.host.*` (`contract.ts`): what the built-in
 * bundle (`main.tsx`) runs with.
 */
import { host, openUrl, signal } from 'nsh';
import { downloadNotStarted, linkNotOpened } from '../core/errors';
import type { HostApi, LocalFile, PickSource } from './api';
import {
  MAX_DELETED_NOTIFICATIONS,
  HOST_CALLS,
  HOST_CONTRACT_MAJOR,
  HOST_CONTRACT_MINOR,
  HOST_EVENTS,
  HostContractError,
  readAnnouncementsChanged,
  readAppsAttach,
  readAppsClosed,
  readAppsNavigate,
  readAppsOpen,
  readAppsRoute,
  readCameraCapture,
  readActionsList,
  readActionsPin,
  readConsentsList,
  readConsentsWithdraw,
  readHello,
  readInstancesAdd,
  readInstancesList,
  readInstancesRemove,
  readInstancesSelect,
  readClipboardWrite,
  readLicensesShow,
  readCommand,
  readCovered,
  readServersChanged,
  readLinkOpen,
  readMenuBar,
  readMenuBarOpenAtLogin,
  readPushOpened,
  readPushSet,
  readPushState,
  readSession,
  readSessionSignOut,
  readSignInBegin,
  signInAttemptId,
  readSignInEnded,
  readInstancesChoose,
  readStandaloneCreate,
  readStandaloneGet,
  readStandaloneOpen,
  readStandaloneRemove,
  readUrlOpen,
  readWidgetRefreshable,
  readWidgetRefreshed,
  readWidgetStarted,
  readWindowChanged,
  ThemeShownPost,
} from './contract';
import type {
  ClipboardWriteRequest,
  PageOpenRequest,
  AppsAttachRequest,
  AppsCloseRequest,
  ActionsListRequest,
  ActionsPinRequest,
  ConsentsWithdrawRequest,
  HelloRequest,
  HostServer,
  InstanceRequest,
  InstancesAddRequest,
  LanguageChangedPost,
  MenuBarOpenAtLoginRequest,
  MenuBarSetRequest,
  NotificationsDeletedPost,
  PushSetRequest,
  ServersStopRequest,
  SessionExpired,
  SignInBeginRequest,
  SignInCancelPost,
  StandaloneRequest,
  UrlOpenRequest,
  WidgetsRefreshPost,
  WidgetsUnitsPost,
} from './contract';
import { base64Bytes, streamOf } from '../core/bytes';
import { browser } from './browser';
import { pickFiles, pickPhotos } from './picker';
import { NativeChatText, NativeSurface } from './surface';

/** The UI bundle's version, sent with `hello`. */
export const UI_VERSION = '0.1.0';

const CALL_TIMEOUT_MS = 15_000;
/** `apps.open` may download and verify a package first. */
const APP_OPEN_TIMEOUT_MS = 120_000;
/** `push.set` may wait for the user to answer the system's prompt. */
const PUSH_SET_TIMEOUT_MS = 120_000;
/** `session.signOut` tells the instance (and drops this device's push
 * registration) before it answers. */
const SIGN_OUT_TIMEOUT_MS = 30_000;
/** The picker's calls reach the instance first (a check, a sign-out, the
 * start of a sign-in) before they answer. */
const INSTANCE_CALL_TIMEOUT_MS = 30_000;

/** `standalone.create` and `remove` have the application quit and tell the
 * instance first. */
const STANDALONE_TIMEOUT_MS = 120_000;

/** Listens for `event`, passing on the payloads `read` takes. */
function listen<T>(
  event: string,
  read: (payload: unknown) => T | null,
  listener: (value: T) => void,
): () => void {
  return host.on(event, (payload) => {
    const value = read(payload);
    if (value) listener(value);
  });
}

/** Says hello and returns the host, or throws a `HostContractError`. */
export async function connectHost(): Promise<HostApi> {
  if (!host.available())
    throw new HostContractError(
      'incompatible',
      'No app hosts this UI: run app/dev.tsx to try it on its own.',
    );
  const request: HelloRequest = {
    contract: { major: HOST_CONTRACT_MAJOR, minor: HOST_CONTRACT_MINOR },
    ui: UI_VERSION,
  };
  const hello = readHello(
    await host.call(HOST_CALLS.hello, request, { timeout: CALL_TIMEOUT_MS }),
  );
  const can = (capability: string) =>
    (hello.capabilities as string[]).includes(capability);
  const open = async (url: string, mode: UrlOpenRequest['mode']) =>
    readUrlOpen(
      await host.call(
        HOST_CALLS.urlOpen,
        { url, mode } satisfies UrlOpenRequest,
        { timeout: CALL_TIMEOUT_MS },
      ),
    );
  const apps: HostApi['apps'] =
    can('apps.open') && can('apps.close')
      ? {
          async open(request) {
            return readAppsOpen(
              await host.call(HOST_CALLS.appsOpen, request, {
                timeout: APP_OPEN_TIMEOUT_MS,
              }),
            );
          },
          openPage:
            can('pages') && can('apps.attach')
              ? async (path) => {
                  const request: PageOpenRequest = { surface: 'page', path };
                  return readAppsOpen(
                    await host.call(HOST_CALLS.appsOpen, request, {
                      timeout: APP_OPEN_TIMEOUT_MS,
                    }),
                  );
                }
              : null,
          attach: can('apps.attach')
            ? async (sessionId, viewId, beside = false) =>
                readAppsAttach(
                  await host.call(
                    HOST_CALLS.appsAttach,
                    {
                      sessionId,
                      viewId,
                      ...(beside && { beside }),
                    } satisfies AppsAttachRequest,
                    { timeout: CALL_TIMEOUT_MS },
                  ),
                ).attached
            : null,
          async close(sessionId, byUser = false) {
            await host.call(
              HOST_CALLS.appsClose,
              {
                sessionId,
                ...(byUser && { byUser }),
              } satisfies AppsCloseRequest,
              { timeout: CALL_TIMEOUT_MS },
            );
          },
          onClosed: (listener) =>
            listen(HOST_EVENTS.appsClosed, readAppsClosed, listener),
          onNavigate: (listener) =>
            listen(HOST_EVENTS.appsNavigate, readAppsNavigate, listener),
          onRoute: can('apps.route')
            ? (listener) =>
                listen(HOST_EVENTS.appsRoute, readAppsRoute, listener)
            : null,
          Surface: NativeSurface,
        }
      : null;
  // Widgets show only in views of the UI's own, so `apps.attach` too.
  const widgets: HostApi['widgets'] =
    apps?.attach && can('widgets')
      ? {
          web: can('widgets.web'),
          units(sessionId, units) {
            host.post(HOST_CALLS.widgetsUnits, {
              sessionId,
              units,
            } satisfies WidgetsUnitsPost);
          },
          refresh(sessionId, requestId) {
            host.post(HOST_CALLS.widgetsRefresh, {
              sessionId,
              requestId,
            } satisfies WidgetsRefreshPost);
          },
          onStarted: (listener) =>
            listen(HOST_EVENTS.widgetsStarted, readWidgetStarted, listener),
          onRefreshable: (listener) =>
            listen(
              HOST_EVENTS.widgetsRefreshable,
              readWidgetRefreshable,
              listener,
            ),
          onRefreshed: (listener) =>
            listen(HOST_EVENTS.widgetsRefreshed, readWidgetRefreshed, listener),
        }
      : null;
  const push: HostApi['push'] = can('push')
    ? {
        async get() {
          return readPushState(
            await host.call(HOST_CALLS.pushGet, null, {
              timeout: CALL_TIMEOUT_MS,
            }),
          );
        },
        async set(enabled) {
          return readPushSet(
            await host.call(
              HOST_CALLS.pushSet,
              { enabled } satisfies PushSetRequest,
              { timeout: PUSH_SET_TIMEOUT_MS },
            ),
          );
        },
        async openSettings() {
          return readUrlOpen(
            await host.call(HOST_CALLS.pushOpenSettings, null, {
              timeout: CALL_TIMEOUT_MS,
            }),
          ).opened;
        },
        onChanged(listener) {
          return host.on(HOST_EVENTS.pushChanged, (payload) => {
            try {
              listener(readPushState(payload));
            } catch (error) {
              console.warn(
                `platform-ui: ignored a push change: ${String(error)}`,
              );
            }
          });
        },
        onOpened(listener) {
          return host.on(HOST_EVENTS.pushOpened, (payload) => {
            try {
              listener(readPushOpened(payload));
            } catch (error) {
              console.warn(
                `platform-ui: ignored an opened push: ${String(error)}`,
              );
            }
          });
        },
      }
    : null;
  const links: HostApi['links'] = can('links')
    ? {
        onOpen(listener) {
          return host.on(HOST_EVENTS.linkOpen, (payload) => {
            try {
              listener(readLinkOpen(payload));
            } catch (error) {
              console.warn(
                `platform-ui: ignored an opened link: ${String(error)}`,
              );
            }
          });
        },
      }
    : null;
  const commands: HostApi['commands'] = can('commands')
    ? {
        onCommand(listener) {
          return host.on(HOST_EVENTS.command, (payload) => {
            try {
              const event = readCommand(payload);
              if (event) listener(event);
            } catch (error) {
              console.warn(`platform-ui: ignored a command: ${String(error)}`);
            }
          });
        },
      }
    : null;
  const window: HostApi['window'] = can('window')
    ? {
        onChanged(listener) {
          return host.on(HOST_EVENTS.windowChanged, (payload) => {
            try {
              listener(readWindowChanged(payload));
            } catch (error) {
              console.warn(
                `platform-ui: ignored a window change: ${String(error)}`,
              );
            }
          });
        },
      }
    : null;
  const announcements: HostApi['announcements'] = can('announcements')
    ? {
        onChanged(listener) {
          return host.on(HOST_EVENTS.announcementsChanged, (payload) => {
            try {
              listener(readAnnouncementsChanged(payload));
            } catch (error) {
              console.warn(
                `platform-ui: ignored a change of announcements: ${String(error)}`,
              );
            }
          });
        },
      }
    : null;
  const call = async (name: string, request: unknown) =>
    host.call(name, request, { timeout: INSTANCE_CALL_TIMEOUT_MS });
  const instances: HostApi['instances'] = can('instances')
    ? {
        async list() {
          return readInstancesList(await call(HOST_CALLS.instancesList, null));
        },
        async add(origin) {
          return readInstancesAdd(
            await call(HOST_CALLS.instancesAdd, {
              origin,
            } satisfies InstancesAddRequest),
          );
        },
        async remove(origin) {
          return readInstancesRemove(
            await call(HOST_CALLS.instancesRemove, {
              origin,
            } satisfies InstanceRequest),
          ).removed;
        },
        async select(origin) {
          return readInstancesSelect(
            await call(HOST_CALLS.instancesSelect, {
              origin,
            } satisfies InstanceRequest),
          );
        },
        async beginSignIn(origin) {
          const answer = await call(HOST_CALLS.signInBegin, {
            origin,
          } satisfies SignInBeginRequest);
          try {
            return readSignInBegin(origin, answer);
          } catch (error) {
            // A sign-in the UI will not show (a page on another origin,
            // say): the host stops polling for it.
            const attemptId = signInAttemptId(answer);
            if (attemptId)
              host.post(HOST_CALLS.signInCancel, {
                attemptId,
              } satisfies SignInCancelPost);
            throw error;
          }
        },
        cancelSignIn(attemptId) {
          host.post(HOST_CALLS.signInCancel, {
            attemptId,
          } satisfies SignInCancelPost);
        },
        onSignInEnded: (listener) =>
          listen(HOST_EVENTS.signInEnded, readSignInEnded, listener),
      }
    : null;
  const application = (
    name: string,
    appId: string,
    timeout = CALL_TIMEOUT_MS,
  ): Promise<unknown> =>
    host.call(name, { appId } satisfies StandaloneRequest, { timeout });
  const standalone: HostApi['standalone'] = can('standalone')
    ? {
        async made(appId) {
          const answer = await application(HOST_CALLS.standaloneGet, appId);
          return readStandaloneGet(answer).made;
        },
        async create(appId) {
          return readStandaloneCreate(
            await application(
              HOST_CALLS.standaloneCreate,
              appId,
              STANDALONE_TIMEOUT_MS,
            ),
          );
        },
        async open(appId) {
          const answer = await application(HOST_CALLS.standaloneOpen, appId);
          return readStandaloneOpen(answer).opened;
        },
        async remove(appId) {
          return readStandaloneRemove(
            await application(
              HOST_CALLS.standaloneRemove,
              appId,
              STANDALONE_TIMEOUT_MS,
            ),
          );
        },
      }
    : null;
  const menuBarCall = (name: string, request: unknown): Promise<unknown> =>
    host.call(name, request, { timeout: CALL_TIMEOUT_MS });
  const menuBar: HostApi['menuBar'] = can('menuBar')
    ? {
        async get() {
          return readMenuBar(await menuBarCall(HOST_CALLS.menuBarGet, null));
        },
        async set(appId, shown) {
          const request: MenuBarSetRequest = { appId, shown };
          return readMenuBar(await menuBarCall(HOST_CALLS.menuBarSet, request));
        },
        async setOpenAtLogin(open) {
          const request: MenuBarOpenAtLoginRequest = { open };
          return readMenuBarOpenAtLogin(
            await menuBarCall(HOST_CALLS.menuBarOpenAtLogin, request),
          );
        },
        onChanged: (listener) =>
          host.on(HOST_EVENTS.menuBarChanged, () => listener()),
      }
    : null;
  // A host without full screen, or older than 1.20, never sends it.
  const covered = signal(false);
  listen(HOST_EVENTS.covered, readCovered, (event) =>
    covered.set(event.covered),
  );
  const running = signal<readonly HostServer[]>([]);
  listen(HOST_EVENTS.serversChanged, readServersChanged, (event) =>
    running.set(event.servers),
  );
  const servers: HostApi['servers'] = can('servers')
    ? {
        running,
        async stop(sessionId) {
          await host.call(
            HOST_CALLS.serversStop,
            { sessionId } satisfies ServersStopRequest,
            { timeout: CALL_TIMEOUT_MS },
          );
        },
      }
    : null;
  return {
    hello,
    covered,
    apps,
    servers,
    standalone,
    menuBar,
    widgets,
    push,
    links,
    commands,
    window,
    announcements,
    instances,
    chooseInstance: can('instances.choose')
      ? async () =>
          readInstancesChoose(
            await host.call(HOST_CALLS.instancesChoose, null, {
              timeout: CALL_TIMEOUT_MS,
            }),
          ).opened
      : null,
    signOut: can('session.signOut')
      ? async () =>
          readSessionSignOut(
            await host.call(HOST_CALLS.sessionSignOut, null, {
              timeout: SIGN_OUT_TIMEOUT_MS,
            }),
          )
      : null,
    ChatText: can('chat.text') ? NativeChatText : null,
    themeChanged: can('theme')
      ? () => host.post(HOST_CALLS.themeChanged, null)
      : null,
    themeShown: can('appThemes')
      ? (appId) =>
          host.post(HOST_CALLS.themeShown, { appId } satisfies ThemeShownPost)
      : null,
    notificationsDeleted: can('notifications.deleted')
      ? (ids) => {
          for (let at = 0; at < ids.length; at += MAX_DELETED_NOTIFICATIONS)
            host.post(HOST_CALLS.notificationsDeleted, {
              notificationIds: ids.slice(at, at + MAX_DELETED_NOTIFICATIONS),
            } satisfies NotificationsDeletedPost);
        }
      : null,
    languageChanged: can('language')
      ? (language) =>
          host.post(HOST_CALLS.languageChanged, {
            language,
          } satisfies LanguageChangedPost)
      : null,
    showLicenses: can('licenses')
      ? async () =>
          readLicensesShow(
            await host.call(HOST_CALLS.licensesShow, null, {
              timeout: CALL_TIMEOUT_MS,
            }),
          ).opened
      : null,
    copy:
      browser?.copy ??
      (can('clipboard.write')
        ? async (text) => {
            const { copied } = readClipboardWrite(
              await host.call(
                HOST_CALLS.clipboardWrite,
                { text } satisfies ClipboardWriteRequest,
                { timeout: CALL_TIMEOUT_MS },
              ),
            );
            if (!copied) throw new Error('not copied');
          }
        : null),
    consents: can('consents')
      ? {
          async list() {
            return readConsentsList(
              await host.call(HOST_CALLS.consentsList, null, {
                timeout: CALL_TIMEOUT_MS,
              }),
            );
          },
          async withdraw({ appId, capability }) {
            return readConsentsWithdraw(
              await host.call(
                HOST_CALLS.consentsWithdraw,
                { appId, capability } satisfies ConsentsWithdrawRequest,
                { timeout: CALL_TIMEOUT_MS },
              ),
            ).withdrawn;
          },
        }
      : null,
    actions: can('actions')
      ? {
          async list(appId) {
            return readActionsList(
              await host.call(
                HOST_CALLS.actionsList,
                { appId } satisfies ActionsListRequest,
                { timeout: CALL_TIMEOUT_MS },
              ),
            );
          },
          async pin({ appId, name }) {
            return readActionsPin(
              await host.call(
                HOST_CALLS.actionsPin,
                { appId, name } satisfies ActionsPinRequest,
                { timeout: CALL_TIMEOUT_MS },
              ),
            ).asked;
          },
        }
      : null,
    async session() {
      return readSession(
        await host.call(HOST_CALLS.sessionGet, null, {
          timeout: CALL_TIMEOUT_MS,
        }),
      );
    },
    onSessionChanged(listener) {
      return host.on(HOST_EVENTS.sessionChanged, (payload) => {
        try {
          listener(readSession(payload));
        } catch (error) {
          console.warn(
            `platform-ui: ignored a session change: ${String(error)}`,
          );
        }
      });
    },
    sessionExpired(expired: SessionExpired) {
      host.post(HOST_CALLS.sessionExpired, expired);
    },
    async openUrl(url) {
      const { opened } = can('url.open')
        ? await open(url, 'browser')
        : await openUrl(url);
      if (!opened) throw linkNotOpened();
    },
    download:
      can('url.open') && can('downloads')
        ? async (url) => {
            const { opened } = await open(url, 'download');
            if (!opened) throw downloadNotStarted();
          }
        : null,
    sources() {
      return can('camera.capture')
        ? ['photos', 'camera', 'files']
        : ['photos', 'files'];
    },
    async pick(source: PickSource): Promise<LocalFile[]> {
      if (source === 'photos') return pickPhotos();
      if (source === 'files') return pickFiles();
      // The user may take a while to frame a photo.
      const photo = readCameraCapture(
        await host.call(HOST_CALLS.cameraCapture, null, { timeout: 0 }),
      );
      if (!photo) return [];
      const bytes = base64Bytes(photo.data);
      return [
        {
          name: photo.name,
          type: photo.type,
          size: bytes.byteLength,
          image: true,
          photo: true,
          stream: () => streamOf(bytes),
        },
      ];
    },
  };
}
