/**
 * Writes `build/app/`, what names an app made for one App, from the folder
 * `hatch app standalone` wrote. `app/build.gradle` reads it where it is
 * there; `build.sh prepare` runs this when HATCH_APP_CONFIG is set.
 *
 *   node clients/android/scripts/prepare-app.ts <folder with hatch-app.json>
 */
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  readAppFolder,
  requireSection,
} from '../../../packages/hatch-platform-api/standalone-app-folder.ts';
import {
  APP_CONFIG_FILE,
  isDevelopmentOrigin,
} from '../../../packages/hatch-platform-api/standalone-app.ts';

/** The most pixels Android shows of an icon: 72 dp on the densest screens. */
const ICON_SIZE = 288;

/**
 * Minutes since 1970: each build made later has a higher one, and Android's
 * limit (2100000000) holds them for millennia.
 */
export const versionCode = (now: Date) => Math.floor(now.getTime() / 60_000);

/** The strings Android reads back as `name`, whatever it has in it. */
export function nameResource(name: string): string {
  // In quotes aapt keeps spaces and apostrophes, and takes no leading `@` or
  // `?` for a reference; XML then wants its own three.
  const quoted = `"${name.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
  const text = quoted
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  return `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name" formatted="false" translatable="false">${text}</string>
</resources>
`;
}

/**
 * The launcher's icon: the image fills what a launcher shows, the middle
 * 72 of the 108 dp of an adaptive icon, and white is under its transparent
 * parts. Without a monochrome layer: Hatch's would stand in for it.
 */
const ICON_RESOURCE = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@android:color/white" />
    <foreground>
        <inset android:drawable="@drawable/app_icon" android:inset="16.67%" />
    </foreground>
</adaptive-icon>
`;

export function prepare(android: string, folder: string, now: Date) {
  const { config, icon, iconSize } = readAppFolder(folder);
  const { applicationId } = requireSection(config.android, '--android-app-id');
  if (iconSize < ICON_SIZE)
    console.warn(
      `warning: ${icon} is ${iconSize} px and Android shows up to ${ICON_SIZE} px, so the icon may look soft.`,
    );

  const out = path.join(android, 'build/app');
  rmSync(out, { recursive: true, force: true });
  const write = (file: string, text: string) => {
    const target = path.join(out, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  };
  const json = (file: string, value: unknown) =>
    write(file, `${JSON.stringify(value, null, 2)}\n`);
  write('res/main/mipmap-anydpi/ic_launcher.xml', ICON_RESOURCE);
  mkdirSync(path.join(out, 'res/main/drawable-nodpi'));
  copyFileSync(icon, path.join(out, 'res/main/drawable-nodpi/app_icon.png'));
  write('res/release/values/app_name.xml', nameResource(config.name));
  write('res/debug/values/app_name.xml', nameResource(`${config.name} Dev`));
  json(`assets/${APP_CONFIG_FILE}`, config);
  json('build.json', {
    applicationId,
    versionCode: versionCode(now),
    // Only a Debug build reaches such an instance.
    debugOnly: isDevelopmentOrigin(config.app.origin),
    deviceHttp: config.native.includes('device-http'),
    health: config.native.includes('health'),
  });
  console.log(
    `Prepared ${config.name} (${applicationId}) for ${config.app.origin}`,
  );
}

if (import.meta.main) {
  const folder = process.argv[2];
  if (!folder) {
    console.error('usage: prepare-app.ts <folder with hatch-app.json>');
    process.exit(2);
  }
  try {
    prepare(
      path.resolve(import.meta.dirname, '..'),
      path.resolve(folder),
      new Date(),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
