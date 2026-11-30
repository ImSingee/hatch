/**
 * Public RPCs of native App packages: the live signed package, the trust
 * material shells verify it with, and the release key's rotation and
 * revocation. Any valid credential may call them.
 */
import type { ConnectRouter } from '@connectrpc/connect';
import { db } from '~/db';
import { liveNativePackage } from '~server/apps/native/packages';
import { nshAppId } from '~server/apps/native/nsh-config';
import {
  revokeReleaseKey,
  rotateReleaseKey,
  runtimeTrust,
  type RuntimeTrust,
} from '~server/apps/native/signing-keys';
import { AppService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/app_pb';
import { publicApiError, publicError } from './errors';

/** Bytes per streamed message. */
const PACKAGE_CHUNK_BYTES = 256 * 1024;

async function appId(idOrSlug: string): Promise<string> {
  const lookup = (where: { id: string } | { slug: string }) =>
    db.query.apps.findFirst({ where, columns: { id: true } });
  const row =
    (await lookup({ id: idOrSlug })) ?? (await lookup({ slug: idOrSlug }));
  if (!row) throw publicApiError('NOT_FOUND');
  return row.id;
}

function trustMessage(trust: RuntimeTrust) {
  return {
    initialized: trust.initialized,
    appIdPattern: trust.appIdPattern,
    roots: trust.roots,
    releaseKeys: trust.releaseKeys.map((key) => ({
      ...key,
      notBefore: key.notBefore.toISOString(),
      notAfter: key.notAfter.toISOString(),
    })),
    revocations: trust.revocations
      ? {
          ...trust.revocations,
          issuedAt: trust.revocations.issuedAt.toISOString(),
        }
      : undefined,
  };
}

export function registerAppPackageApi(router: ConnectRouter): void {
  router.rpc(AppService.method.getAppPackage, async function* (input, context) {
    let signed;
    try {
      signed = await liveNativePackage(await appId(input.id));
    } catch (error) {
      throw publicError(error);
    }
    yield {
      part: {
        case: 'package',
        value: {
          appId: signed.appId,
          deploymentId: signed.deploymentId,
          version: signed.version,
          build: signed.build,
          nshAppId: nshAppId(signed.appId),
          nshVersion: signed.nshVersion ?? undefined,
          sha256: signed.sha256,
          size: signed.size,
          keyId: signed.keyId,
          bytecode: signed.bytecode,
        },
      },
    };
    for (let at = 0; at < signed.bytes.length; at += PACKAGE_CHUNK_BYTES) {
      if (context.signal.aborted) return;
      yield {
        part: {
          case: 'chunk',
          value: signed.bytes.subarray(at, at + PACKAGE_CHUNK_BYTES),
        },
      };
    }
  });
  router.rpc(AppService.method.getAppRuntimeTrust, async () => {
    try {
      return { trust: trustMessage(await runtimeTrust()) };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.rotateAppReleaseKey, async (input) => {
    try {
      const rotation = await rotateReleaseKey({
        revokePrevious: input.revokePrevious,
        expectedActiveKeyId: input.expectedActiveKeyId || undefined,
      });
      return { ...rotation, trust: trustMessage(rotation.trust) };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.revokeAppReleaseKey, async (input) => {
    try {
      const revocation = await revokeReleaseKey(input.keyId);
      return { ...revocation, trust: trustMessage(revocation.trust) };
    } catch (error) {
      throw publicError(error);
    }
  });
}
