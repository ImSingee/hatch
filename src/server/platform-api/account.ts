/** Public RPCs on the acting user's own account: name, avatar and login sessions. */
import type { ConnectRouter, HandlerContext } from '@connectrpc/connect';
import { getUserName, setUserName } from '~server/account-name-store';
import {
  listUserSessions,
  revokeUserSession,
} from '~server/account-session-store';
import { MAX_SQUARE_IMAGE_BYTES } from '~server/images/square-image';
import { listPage } from '~server/list-page';
import {
  clearUserAvatar,
  getUserAvatar,
  setUserAvatar,
  type UserAvatarView,
} from '~server/user-avatar-store';
import { AccountService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/account_pb';
import { accountUserId } from './acting-user';
import { publicApiContext } from './context';

const avatarMessage = (avatar: UserAvatarView) => ({
  avatar: {
    key: avatar.key ?? undefined,
    path: avatar.path ?? undefined,
    sizes: avatar.sizes,
  },
});

/** The login session that authenticates the call; null for a key or a Run. */
const currentSessionId = (context: HandlerContext) =>
  context.values.get(publicApiContext).session?.id ?? null;

export function registerAccountApi(router: ConnectRouter, framing: number) {
  router.rpc(AccountService.method.getName, async (_input, context) => ({
    name: await getUserName(await accountUserId(context)),
  }));
  router.rpc(AccountService.method.setName, async (input, context) => ({
    name: await setUserName(await accountUserId(context), input.name),
  }));
  router.rpc(AccountService.method.getAvatar, async (_input, context) =>
    avatarMessage(await getUserAvatar(await accountUserId(context))),
  );
  router.rpc(
    AccountService.method.setAvatar,
    async (input, context) =>
      avatarMessage(
        await setUserAvatar(
          await accountUserId(context),
          Buffer.from(input.image),
        ),
      ),
    // JSON carries `bytes` as base64, four characters per three bytes; the
    // domain service caps the decoded image.
    { readMaxBytes: Math.ceil(MAX_SQUARE_IMAGE_BYTES / 3) * 4 + framing },
  );
  router.rpc(AccountService.method.clearAvatar, async (_input, context) =>
    avatarMessage(await clearUserAvatar(await accountUserId(context))),
  );
  router.rpc(
    AccountService.method.listLoginSessions,
    async (input, context) => {
      const page = listPage(
        await listUserSessions(
          await accountUserId(context),
          currentSessionId(context),
        ),
        input,
      );
      return {
        sessions: page.items.map((session) => ({
          id: session.id,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          expiresAt: session.expiresAt,
          ipAddress: session.ipAddress ?? undefined,
          userAgent: session.userAgent ?? undefined,
          current: session.isCurrent,
        })),
        nextCursor: page.nextCursor,
      };
    },
  );
  router.rpc(
    AccountService.method.revokeLoginSession,
    async (input, context) => ({
      revoked: await revokeUserSession(
        await accountUserId(context),
        input.sessionId,
        currentSessionId(context),
      ),
    }),
  );
}
