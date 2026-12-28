/**
 * Public RPCs on the acting user's own account: name, avatar, login sessions,
 * password, API keys and passkeys.
 */
import type { ConnectRouter, HandlerContext } from '@connectrpc/connect';
import {
  createUserApiKey,
  listUserApiKeys,
  revokeUserApiKey,
  type AccountApiKey,
} from '~server/account-api-key-store';
import { getUserName, setUserName } from '~server/account-name-store';
import {
  deleteUserPasskey,
  listUserPasskeys,
  renameUserPasskey,
  type AccountPasskey,
} from '~server/account-passkey-store';
import { changeUserPassword } from '~server/account-password-store';
import { sessionCookie } from '~server/auth/session-cookie';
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

/** The API key that authenticates the call, if one does. */
const currentApiKeyId = (context: HandlerContext) => {
  const { status } = context.values.get(publicApiContext);
  return status?.credentialType === 'api-key' ? status.key.id : null;
};

const apiKeyMessage = (key: AccountApiKey, currentId: string | null) => ({
  id: key.id,
  name: key.name,
  start: key.start,
  createdAt: key.createdAt,
  expiresAt: key.expiresAt ?? undefined,
  lastUsedAt: key.lastUsedAt ?? undefined,
  current: key.id === currentId,
});

const passkeyMessage = (passkey: AccountPasskey) => ({
  id: passkey.id,
  name: passkey.name ?? undefined,
  createdAt: passkey.createdAt ?? undefined,
  authenticator: passkey.authenticator ?? undefined,
});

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
  router.rpc(AccountService.method.changePassword, async (input, context) => {
    const { session } = context.values.get(publicApiContext);
    const { signedOut, renewed } = await changeUserPassword(
      await accountUserId(context),
      { current: input.currentPassword, next: input.newPassword },
      // Only a browser can be handed a new token here: it keeps the cookie of
      // the answer. An app and the CLI hold theirs themselves.
      session ? { id: session.id, renew: session.cookie === true } : null,
    );
    if (renewed)
      context.responseHeader.set(
        'set-cookie',
        sessionCookie(renewed, context.requestHeader.get('origin') ?? ''),
      );
    return { signedOutSessions: signedOut };
  });
  router.rpc(AccountService.method.listApiKeys, async (input, context) => {
    const page = listPage(
      await listUserApiKeys(await accountUserId(context)),
      input,
    );
    const current = currentApiKeyId(context);
    return {
      apiKeys: page.items.map((key) => apiKeyMessage(key, current)),
      nextCursor: page.nextCursor,
    };
  });
  router.rpc(AccountService.method.createApiKey, async (input, context) => {
    const { apiKey, key } = await createUserApiKey(
      await accountUserId(context),
      { name: input.name, expiresIn: input.expiresInSeconds },
    );
    return { apiKey: apiKeyMessage(apiKey, null), key };
  });
  router.rpc(AccountService.method.revokeApiKey, async (input, context) => ({
    revoked: await revokeUserApiKey(
      await accountUserId(context),
      input.apiKeyId,
    ),
  }));
  router.rpc(AccountService.method.listPasskeys, async (input, context) => {
    const page = listPage(
      await listUserPasskeys(await accountUserId(context)),
      input,
    );
    return {
      passkeys: page.items.map(passkeyMessage),
      nextCursor: page.nextCursor,
    };
  });
  router.rpc(AccountService.method.renamePasskey, async (input, context) => ({
    passkey: passkeyMessage(
      await renameUserPasskey(
        await accountUserId(context),
        input.passkeyId,
        input.name,
      ),
    ),
  }));
  router.rpc(AccountService.method.deletePasskey, async (input, context) => ({
    deleted: await deleteUserPasskey(
      await accountUserId(context),
      input.passkeyId,
    ),
  }));
}
