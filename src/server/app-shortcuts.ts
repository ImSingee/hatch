/**
 * Server Functions for an App's home-screen page (the App manage page). The
 * public AppService RPCs call the same domain service.
 */
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { authMiddleware } from './auth';
import { MAX_APP_ICON_BYTES } from './apps/icon';
import {
  clearAppShortcutIcon,
  disableAppShortcut,
  enableAppShortcut,
  getAppShortcut,
  rotateAppShortcut,
  setAppShortcutIcon,
} from './apps/shortcut';
import { idSchema } from './validation';

export const getAppShortcutFn = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .validator((id: string) => idSchema.parse(id))
  .handler(({ data }) => getAppShortcut(data));

const changes = {
  enable: enableAppShortcut,
  rotate: rotateAppShortcut,
  disable: disableAppShortcut,
  clearIcon: clearAppShortcutIcon,
};
const changeSchema = z.object({
  id: idSchema,
  change: z.enum(['enable', 'rotate', 'disable', 'clearIcon']),
});
export type AppShortcutChange = z.infer<typeof changeSchema>['change'];

export const changeAppShortcutFn = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator((data: z.input<typeof changeSchema>) => changeSchema.parse(data))
  .handler(({ data }) => changes[data.change](data.id));

const uploadSchema = z.object({
  id: idSchema,
  // Base64 of at most MAX_APP_ICON_BYTES; the domain service re-checks bytes.
  imageBase64: z
    .string()
    .min(1)
    .max(Math.ceil(MAX_APP_ICON_BYTES / 3) * 4),
});

export const uploadAppShortcutIconFn = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator((data: z.input<typeof uploadSchema>) => uploadSchema.parse(data))
  .handler(({ data }) =>
    setAppShortcutIcon(data.id, Buffer.from(data.imageBase64, 'base64')),
  );
