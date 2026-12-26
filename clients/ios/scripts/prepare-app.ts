/**
 * Writes `build/app/`, the XcodeGen project of an app made for one App, from
 * the folder `hatch app standalone` wrote. It includes `project.yml` and
 * overrides only what names the app; `build.sh prepare` runs it when
 * HATCH_APP_CONFIG is set.
 *
 *   node clients/ios/scripts/prepare-app.ts <folder with hatch-app.json>
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  APP_CONFIG_FILE,
  AppConfigError,
  type AppConfig,
  isDevelopmentOrigin,
  parseAppConfig,
  pngSize,
} from '../../../packages/hatch-platform-api/standalone-app.ts';

const CONFIGURATIONS = ['Release', 'Debug'] as const;
type Configuration = (typeof CONFIGURATIONS)[number];
const FOLDER = 'build/app';
const ICON_SIZE = 1024;

const per = <T>(value: (configuration: Configuration) => T) =>
  Object.fromEntries(CONFIGURATIONS.map((name) => [name, value(name)]));

/** YYYYMMDDhhmm in UTC: each build made later has a higher number. */
export const buildNumber = (now: Date) =>
  now.toISOString().replace(/\D/g, '').slice(0, 12);

/** The XcodeGen spec, beside `project.yml` in everything but its ids. */
export function appProject(config: AppConfig, build: string) {
  const id = (configuration: Configuration) =>
    config.ios.bundleId + (configuration === 'Debug' ? '.dev' : '');
  // Xcode reads `$(…)` in a setting, so a `$` of the name comes from one.
  const name = (configuration: Configuration) =>
    config.name.replaceAll('$', '$(HATCH_DOLLAR)') +
    (configuration === 'Debug' ? ' Dev' : '');
  const named = (configuration: Configuration, suffix = '') => ({
    PRODUCT_BUNDLE_IDENTIFIER: id(configuration) + suffix,
    HATCH_DISPLAY_NAME: name(configuration),
    // An id is a valid scheme, and no other app has it.
    HATCH_URL_SCHEME: id(configuration),
  });
  return {
    include: [{ path: 'project.yml', relativePaths: false }],
    settings: {
      base: {
        HATCH_DOLLAR: '$',
        CURRENT_PROJECT_VERSION: build,
        // Hatch's own announcements are not this app's.
        HATCH_CENTRAL_SERVER_URL: '',
        HATCH_CENTRAL_SERVER_KEYS: '',
      },
      configs: per((c) => ({ HATCH_SHARED_KEYCHAIN_GROUP: `${id(c)}.shared` })),
    },
    targets: {
      Hatch: {
        sources: [
          { path: `${FOLDER}/${APP_CONFIG_FILE}`, buildPhase: 'resources' },
          { path: `${FOLDER}/Assets.xcassets` },
        ],
        ...(isDevelopmentOrigin(config.app.origin)
          ? {
              preBuildScripts: [
                {
                  name: 'Refuse a release for an http:// instance',
                  basedOnDependencyAnalysis: false,
                  script:
                    'if [ "$CONFIGURATION" = Release ]; then echo "error: only a Debug build reaches an http:// instance; make hatch-app.json with an https:// --origin"; exit 1; fi',
                },
              ],
            }
          : {}),
        settings: {
          base: {
            ASSETCATALOG_COMPILER_APPICON_NAME: 'AppMade',
            // The phrases for Siri are fixed as the app is built.
            SWIFT_ACTIVE_COMPILATION_CONDITIONS: '$(inherited) HATCH_ONE_APP',
          },
          configs: per((c) => named(c)),
        },
      },
      NotificationService: {
        settings: {
          configs: per((c) => ({
            PRODUCT_BUNDLE_IDENTIFIER: `${id(c)}.NotificationService`,
            HATCH_DISPLAY_NAME: name(c),
          })),
        },
      },
      Widgets: {
        settings: {
          base: { HATCH_ONE_APP: 'YES' },
          configs: per((c) => named(c, '.Widgets')),
        },
      },
    },
  };
}

function prepare(ios: string, folder: string) {
  const config = parseAppConfig(
    readFileSync(path.join(folder, APP_CONFIG_FILE), 'utf8'),
  );
  const icon = path.join(folder, config.icon);
  const size = pngSize(readFileSync(icon));
  if (!size || size.width !== size.height)
    throw new AppConfigError(`${icon} must be a square PNG.`);
  if (size.width < ICON_SIZE)
    console.warn(
      `warning: ${icon} is ${size.width} px and is enlarged to ${ICON_SIZE} px, so the icon looks soft.`,
    );

  const out = path.join(ios, FOLDER);
  rmSync(out, { recursive: true, force: true });
  const set = path.join(out, 'Assets.xcassets', 'AppMade.appiconset');
  mkdirSync(set, { recursive: true });
  const json = (file: string, value: unknown) =>
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  const info = { author: 'xcode', version: 1 };
  json(path.join(out, 'Assets.xcassets', 'Contents.json'), { info });
  json(path.join(set, 'Contents.json'), {
    images: [
      {
        filename: 'AppIcon.png',
        idiom: 'universal',
        platform: 'ios',
        size: `${ICON_SIZE}x${ICON_SIZE}`,
      },
    ],
    info,
  });
  // The App Store takes no icon with transparency; a JPEG has none (sips
  // puts white under it).
  const flat = path.join(out, 'icon.jpg');
  const sips = (...args: string[]) => execFileSync('sips', args);
  sips(
    '-s',
    'format',
    'jpeg',
    '-s',
    'formatOptions',
    'best',
    icon,
    '--out',
    flat,
  );
  const pixels = String(ICON_SIZE);
  sips(
    '-s',
    'format',
    'png',
    '-z',
    pixels,
    pixels,
    flat,
    '--out',
    path.join(set, 'AppIcon.png'),
  );
  rmSync(flat);
  json(path.join(out, APP_CONFIG_FILE), config);
  json(
    path.join(out, 'project.json'),
    appProject(config, buildNumber(new Date())),
  );
  console.log(
    `Prepared ${config.name} (${config.ios.bundleId}) for ${config.app.origin}`,
  );
}

if (import.meta.main) {
  const folder = process.argv[2];
  if (!folder) {
    console.error('usage: prepare-app.ts <folder with hatch-app.json>');
    process.exit(2);
  }
  try {
    prepare(path.resolve(import.meta.dirname, '..'), path.resolve(folder));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
