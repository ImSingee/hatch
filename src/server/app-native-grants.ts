/**
 * Server functions for an App's native capability grants (the App manage
 * page). The public AppService RPCs call the same domain service.
 */
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { authMiddleware, requireSession } from './auth';
import { nativeGrantParamsFromRecord } from './apps/native/grant-params';
import { idSchema } from './validation';
import {
  grantNativeCapability,
  listNativeGrants,
  revokeNativeCapability,
  type NativeGrantsView,
} from './apps/native/grants';

export type {
  NativeCapabilityState,
  NativeGrantView,
  NativeGrantsView,
} from './apps/native/grants';

const capabilitySchema = z.string().min(1).max(64);

export const listNativeGrantsFn = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .validator((id: string) => idSchema.parse(id))
  .handler(async ({ data: id }): Promise<NativeGrantsView> =>
    listNativeGrants(id),
  );

export const grantNativeCapabilityFn = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(
    (input: {
      id: string;
      capability: string;
      params?: Record<string, string[]>;
    }) => {
      const { id, capability } = z
        .object({ id: idSchema, capability: capabilitySchema })
        .parse(input);
      // Own entries only: `__proto__` is refused like the RPC refuses it.
      return input.params === undefined
        ? { id, capability }
        : { id, capability, params: nativeGrantParamsFromRecord(input.params) };
    },
  )
  .handler(async ({ data }): Promise<NativeGrantsView> => {
    const { user } = await requireSession();
    return grantNativeCapability(data.id, data.capability, data.params, {
      kind: 'user',
      userId: user.id,
    });
  });

export const revokeNativeCapabilityFn = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator((input: { id: string; capability: string }) =>
    z.object({ id: idSchema, capability: capabilitySchema }).parse(input),
  )
  .handler(async ({ data }): Promise<NativeGrantsView> =>
    revokeNativeCapability(data.id, data.capability),
  );
