/**
 * Server-only: an App's home-screen shortcut.
 *
 * While it is on, `/s/<token>` is a page anyone may open without a session
 * (`src/server/shortcut-page.ts`). Added to a phone's home screen, it opens
 * the App in Hatch. The address is not a secret: the page shows the App's
 * name, slug and picture and this instance's address, and gives access to
 * nothing.
 */
import { randomBytes } from 'node:crypto';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import sharp from 'sharp';
import { appIconDir } from '~agent/paths';
import { db, schema } from '~/db';
import { getPlatformEnv } from '~/env';
import { AppError } from '~server/errors';
import { readCandidate } from '~server/images/candidates';
import { monogramPng } from '~server/images/monogram';
import {
  encodeSquareImage,
  readSquareImage,
  removeSquareImageKey,
  writeSquareImage,
} from '~server/images/square-image';
import { readAppIcon } from './icon';
import { isValidAppId } from './manifest';

/** The one stored and served size, in pixels. */
export const SHORTCUT_ICON_SIZE = 256;
const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;

/** Where the shortcut's picture comes from. */
export type AppShortcutIconSource = 'shortcut' | 'app' | 'monogram';

export type AppShortcutView = {
  enabled: boolean;
  /** The page to add to a home screen; null while the shortcut is off. */
  url: string | null;
  iconSource: AppShortcutIconSource;
  /**
   * Path of the picture on this instance, readable without a session; null
   * while the shortcut is off. It changes with the picture.
   */
  iconPath: string | null;
};

const columns = {
  id: true,
  slug: true,
  name: true,
  icon: true,
  shortcutToken: true,
  shortcutIcon: true,
} as const;
type ShortcutRow = {
  id: string;
  slug: string;
  name: string;
  icon: string | null;
  shortcutToken: string | null;
  shortcutIcon: string | null;
};

const notFound = () =>
  new AppError('App not found.', 404, { code: 'app.notFound' });

/** The instance's configured public origin, never the request's host. */
export function publicOrigin(): string {
  return getPlatformEnv().appUrl;
}

export function shortcutIconPath(app: ShortcutRow): string {
  const version = app.shortcutIcon ?? app.icon;
  return `/s/${app.shortcutToken}/icon.png${version ? `?v=${version}` : ''}`;
}

function view(app: ShortcutRow): AppShortcutView {
  const on = app.shortcutToken !== null;
  return {
    enabled: on,
    url: on ? `${publicOrigin()}/s/${app.shortcutToken}` : null,
    iconSource: app.shortcutIcon ? 'shortcut' : app.icon ? 'app' : 'monogram',
    iconPath: on ? shortcutIconPath(app) : null,
  };
}

async function requireApp(id: string): Promise<ShortcutRow> {
  const app = isValidAppId(id)
    ? await db.query.apps.findFirst({ where: { id }, columns })
    : undefined;
  if (!app) throw notFound();
  return app;
}

export async function getAppShortcut(id: string): Promise<AppShortcutView> {
  return view(await requireApp(id));
}

const newToken = () => randomBytes(16).toString('base64url');

/** Turn the shortcut on. One that is on already keeps its address. */
export async function enableAppShortcut(id: string): Promise<AppShortcutView> {
  const app = await requireApp(id);
  await db
    .update(schema.apps)
    .set({ shortcutToken: newToken() })
    .where(and(eq(schema.apps.id, app.id), isNull(schema.apps.shortcutToken)));
  return getAppShortcut(app.id);
}

/**
 * Give the shortcut a new address. Icons added with the old one stop
 * working for good.
 */
export async function rotateAppShortcut(id: string): Promise<AppShortcutView> {
  const app = await requireApp(id);
  const [changed] = await db
    .update(schema.apps)
    .set({ shortcutToken: newToken() })
    .where(
      and(eq(schema.apps.id, app.id), isNotNull(schema.apps.shortcutToken)),
    )
    .returning({ id: schema.apps.id });
  if (!changed)
    throw new AppError("The App's home-screen page is off.", 409, {
      code: 'appShortcut.off',
    });
  return getAppShortcut(app.id);
}

/**
 * Turn the shortcut off and forget its address: icons already added stop
 * working, also after it is turned on again. Its picture is kept.
 */
export async function disableAppShortcut(id: string): Promise<AppShortcutView> {
  const app = await requireApp(id);
  await db
    .update(schema.apps)
    .set({ shortcutToken: null })
    .where(eq(schema.apps.id, app.id));
  return getAppShortcut(app.id);
}

const removeKey = (id: string, key: string | null) =>
  removeSquareImageKey(appIconDir(id), key, [SHORTCUT_ICON_SIZE]);

/** Point the shortcut at `key`; the row lock gives each caller its own old key. */
async function swapIconKey(id: string, key: string | null) {
  const previous = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ key: schema.apps.shortcutIcon })
      .from(schema.apps)
      .where(eq(schema.apps.id, id))
      .for('update');
    if (!current) return undefined;
    await tx
      .update(schema.apps)
      .set({ shortcutIcon: key })
      .where(eq(schema.apps.id, id));
    return current.key;
  });
  if (previous === undefined) {
    // The App was deleted meanwhile; leave nothing behind.
    await removeKey(id, key);
    throw notFound();
  }
  await removeKey(id, previous);
}

/** Give the shortcut a picture of its own, whether it is on or off. */
export async function setAppShortcutIcon(
  id: string,
  bytes: Buffer,
): Promise<AppShortcutView> {
  const app = await requireApp(id);
  const encoded = await encodeSquareImage(
    bytes,
    'Icon',
    [SHORTCUT_ICON_SIZE],
    'app.icon',
  );
  await swapIconKey(
    app.id,
    await writeSquareImage(appIconDir(app.id), encoded),
  );
  return getAppShortcut(app.id);
}

export async function setAppShortcutIconFromCandidate(
  id: string,
  candidateId: string,
): Promise<AppShortcutView> {
  const bytes = await readCandidate(candidateId);
  if (!bytes) throw new AppError('Image candidate not found or expired.', 404);
  return setAppShortcutIcon(id, bytes);
}

/** Show the App's own icon again. */
export async function clearAppShortcutIcon(
  id: string,
): Promise<AppShortcutView> {
  const app = await requireApp(id);
  await swapIconKey(app.id, null);
  return getAppShortcut(app.id);
}

/** What the page of a shortcut that is on shows. */
export async function findShortcut(token: string) {
  if (!TOKEN_RE.test(token)) return null;
  return (
    (await db.query.apps.findFirst({
      where: { shortcutToken: token },
      columns,
    })) ?? null
  );
}

/**
 * The picture of a shortcut that is on, always opaque: phones put a
 * transparent icon on a ground of their own (iOS on black).
 */
export async function readShortcutIcon(token: string): Promise<Buffer | null> {
  const app = await findShortcut(token);
  if (!app) return null;
  const image =
    (await readSquareImage(
      appIconDir(app.id),
      app.shortcutIcon,
      SHORTCUT_ICON_SIZE,
    )) ?? (await readAppIcon(app.id, SHORTCUT_ICON_SIZE));
  return image
    ? sharp(image.body).flatten({ background: '#ffffff' }).png().toBuffer()
    : monogramPng(app.name, app.id, SHORTCUT_ICON_SIZE);
}
