/**
 * The native host, over `hatch.host.*` (`contract.ts`): what the built-in
 * bundle (`main.tsx`) runs with.
 */
import { host, openUrl } from 'nsh';
import { linkNotOpened } from '../core/errors';
import type { HostApi, LocalFile, PickSource } from './api';
import {
  HOST_CALLS,
  HOST_CONTRACT_MAJOR,
  HOST_CONTRACT_MINOR,
  HOST_EVENTS,
  HostContractError,
  readAppsAttach,
  readAppsClosed,
  readAppsOpen,
  readCameraCapture,
  readHello,
  readPushOpened,
  readPushSet,
  readPushState,
  readSession,
  readUrlOpen,
} from './contract';
import type {
  AppsAttachRequest,
  AppsCloseRequest,
  HelloRequest,
  PushSetRequest,
  SessionExpired,
  UrlOpenRequest,
} from './contract';
import { base64Bytes, pickFiles, pickPhotos, streamOf } from './picker';

/** The UI bundle's version, sent with `hello`. */
export const UI_VERSION = '0.1.0';

const CALL_TIMEOUT_MS = 15_000;
/** `apps.open` may download and verify a package first. */
const APP_OPEN_TIMEOUT_MS = 120_000;
/** `push.set` may wait for the user to answer the system's prompt. */
const PUSH_SET_TIMEOUT_MS = 120_000;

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
          attach: can('apps.attach')
            ? async (sessionId, viewId) =>
                readAppsAttach(
                  await host.call(
                    HOST_CALLS.appsAttach,
                    { sessionId, viewId } satisfies AppsAttachRequest,
                    { timeout: CALL_TIMEOUT_MS },
                  ),
                ).attached
            : null,
          async close(sessionId) {
            await host.call(
              HOST_CALLS.appsClose,
              { sessionId } satisfies AppsCloseRequest,
              { timeout: CALL_TIMEOUT_MS },
            );
          },
          onClosed(listener) {
            return host.on(HOST_EVENTS.appsClosed, (payload) => {
              const event = readAppsClosed(payload);
              if (event) listener(event);
            });
          },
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
  return {
    hello,
    apps,
    push,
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
        ? readUrlOpen(
            await host.call(
              HOST_CALLS.urlOpen,
              { url, mode: 'browser' } satisfies UrlOpenRequest,
              { timeout: CALL_TIMEOUT_MS },
            ),
          )
        : await openUrl(url);
      if (!opened) throw linkNotOpened();
    },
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
