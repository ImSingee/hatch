/** The folder `hatch app standalone` wrote, as the builds of such an app read it. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  APP_CONFIG_FILE,
  AppConfigError,
  type AppConfig,
  parseAppConfig,
  pngSize,
} from './standalone-app.ts';

/** The folder's checked file, and its icon with its width and height. */
export function readAppFolder(folder: string): {
  config: AppConfig;
  icon: string;
  iconSize: number;
} {
  const config = parseAppConfig(
    readFileSync(path.join(folder, APP_CONFIG_FILE), 'utf8'),
  );
  const icon = path.join(folder, config.icon);
  const size = pngSize(readFileSync(icon));
  if (!size || size.width !== size.height)
    throw new AppConfigError(`${icon} must be a square PNG.`);
  return { config, icon, iconSize: size.width };
}

/** The section a build is for; a folder made for other systems alone is refused. */
export function requireSection<T>(section: T | undefined, flag: string): T {
  if (section === undefined)
    throw new AppConfigError(
      `${APP_CONFIG_FILE} is not for this system: make the folder again with ${flag}, beside the id it has already.`,
    );
  return section;
}
