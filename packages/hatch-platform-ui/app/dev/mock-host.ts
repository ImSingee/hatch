/**
 * The dev harness's host: what a native host would answer, from the
 * instance and token `scripts/dev-sign-in.ts` wrote to `instance.gen.ts`
 * (gitignored). Only `dev.tsx` imports it, so no credential code reaches
 * the built-in bundle.
 */
import { openUrl, platform } from 'nsh';
import { linkNotOpened } from '../core/errors';
import type { HostApi } from '../host/api';
import { HOST_CONTRACT_MAJOR, readSession } from '../host/contract';
import type { HostSession } from '../host/contract';
import { pickFiles, pickPhotos } from '../host/picker';
import { DEV_INSTANCE } from './instance.gen';

export function mockHost(): HostApi {
  const listeners = new Set<(session: HostSession) => void>();
  let session: HostSession = DEV_INSTANCE ? readSession(DEV_INSTANCE) : null;
  return {
    hello: {
      contract: { min: HOST_CONTRACT_MAJOR, max: HOST_CONTRACT_MAJOR },
      host: { name: 'Dev harness', version: '0', platform: platform.os },
      capabilities: ['url.open'],
    },
    async session() {
      return session;
    },
    onSessionChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sessionExpired() {
      // A native host would sign in again; the harness signs out, and
      // `pnpm platform-ui:sign-in` gets a new token.
      console.warn(
        'platform-ui dev: the instance refused the token; run the dev sign-in again.',
      );
      session = null;
      for (const listener of listeners) listener(null);
    },
    async openUrl(url) {
      if (!(await openUrl(url)).opened) throw linkNotOpened();
    },
    sources() {
      return ['photos', 'files'];
    },
    pick(source) {
      return source === 'photos' ? pickPhotos() : pickFiles();
    },
  };
}
