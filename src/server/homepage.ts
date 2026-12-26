import { createServerFn } from '@tanstack/react-start';
import { homepageTargetSchema, type HomepageTarget } from '~/homepage';
import { authMiddleware, requireSession } from './auth';
import {
  homepageState,
  listHomepageApps,
  saveHomepage,
} from './homepage-store';

export type HomepageSettings = {
  userId: string;
  homepage: HomepageTarget;
  available: boolean;
  apps: { id: string; name: string }[];
};

export const getHomepageSettings = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .handler(async (): Promise<HomepageSettings> => {
    const { user } = await requireSession();
    const { homepage, available } = await homepageState(user.id);
    return {
      userId: user.id,
      homepage,
      available,
      apps: await listHomepageApps(),
    };
  });

export const updateHomepageSettings = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator((input: HomepageTarget) => homepageTargetSchema.parse(input))
  .handler(async ({ data }): Promise<HomepageSettings> => {
    const { user } = await requireSession();
    const { homepage, available } = await saveHomepage(user.id, data);
    return {
      userId: user.id,
      homepage,
      available,
      apps: await listHomepageApps(),
    };
  });

/** Read fresh on every entry so other browsers' changes take effect. */
export const getHomepageDestination = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .handler(async (): Promise<string> => {
    const { user } = await requireSession();
    return (await homepageState(user.id)).path;
  });
