/**
 * `ServerService.GetPlatformUiPackage`: the signed platform UI package this
 * instance serves, streamed as `GetAppPackage` streams an App's. Any valid
 * credential may call it.
 */
import type { HandlerContext } from '@connectrpc/connect';
import { platformUiPackage } from '~server/platform-ui/package';
import { publicError } from './errors';

/** Bytes per streamed message, as `GetAppPackage` sends them. */
const PACKAGE_CHUNK_BYTES = 256 * 1024;

export async function* getPlatformUiPackage(
  input: { descriptionOnly: boolean },
  context: HandlerContext,
) {
  let signed;
  try {
    signed = await platformUiPackage({ bytes: !input.descriptionOnly });
  } catch (error) {
    throw publicError(error);
  }
  yield {
    part: {
      case: 'package' as const,
      value: {
        nshAppId: signed.nshAppId,
        version: signed.version,
        build: signed.build,
        hostApi: signed.hostApi,
        commit: signed.commit ?? undefined,
        commitTime: signed.commitTime ?? undefined,
        nshVersion: signed.nshVersion,
        sha256: signed.sha256,
        size: signed.size,
        keyId: signed.keyId,
        bytecode: signed.bytecode,
      },
    },
  };
  const bytes = signed.bytes;
  if (input.descriptionOnly || !bytes) return;
  for (let at = 0; at < bytes.length; at += PACKAGE_CHUNK_BYTES) {
    if (context.signal.aborted) return;
    yield {
      part: {
        case: 'chunk' as const,
        value: bytes.subarray(at, at + PACKAGE_CHUNK_BYTES),
      },
    };
  }
}
