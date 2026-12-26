/** Server-only: the homepage preference as its public RPC messages. */
import type { MessageInitShape } from '@bufbuild/protobuf';
import { homepageTargetSchema, type HomepageTarget } from '~/homepage';
import { cleanEntryHash, MAX_ENTRY_HASH_LEN } from '~server/apps/sidebar';
import type { HomepageState } from '~server/homepage-store';
import type {
  HomepageTarget as HomepageTargetMessage,
  HomepageTargetSchema,
} from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/preference_pb';
import { publicApiError } from './errors';

function targetMessage(
  homepage: HomepageTarget,
): MessageInitShape<typeof HomepageTargetSchema> {
  if (homepage.kind === 'page')
    return { target: { case: 'page', value: homepage.page } };
  if (homepage.kind === 'dashboard')
    return { target: { case: 'dashboardId', value: homepage.dashboardId } };
  return {
    target: {
      case: 'app',
      value: {
        appId: homepage.appId,
        entryHash: homepage.entryHash ?? undefined,
      },
    },
  };
}

export const homepageMessage = (state: HomepageState) => ({
  target: targetMessage(state.homepage),
  available: state.available,
  path: state.path,
});

/** The choice a request names; `appId` resolves an App ID or slug. */
export async function homepageTarget(
  message: HomepageTargetMessage | undefined,
  appId: (idOrSlug: string) => Promise<string>,
): Promise<HomepageTarget> {
  const target = message?.target;
  const input =
    target?.case === 'page'
      ? { kind: 'page', page: target.value }
      : target?.case === 'dashboardId'
        ? { kind: 'dashboard', dashboardId: target.value }
        : target?.case === 'app'
          ? {
              kind: 'app',
              appId: await appId(target.value.appId),
              entryHash: target.value.entryHash ?? null,
            }
          : null;
  const parsed = homepageTargetSchema.safeParse(input);
  if (!parsed.success) throw publicApiError('BAD_REQUEST');
  // The store caps the entry's length; a caller must not lose part of it.
  if (
    parsed.data.kind === 'app' &&
    cleanEntryHash(parsed.data.entryHash ?? '').length > MAX_ENTRY_HASH_LEN
  )
    throw publicApiError(
      'BAD_REQUEST',
      `The entry point is longer than ${MAX_ENTRY_HASH_LEN} characters.`,
    );
  return parsed.data;
}
