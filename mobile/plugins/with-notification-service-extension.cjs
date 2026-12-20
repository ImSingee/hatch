const fs = require('node:fs');
const path = require('node:path');
const {
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
} = require('expo/config-plugins');

const TARGET = 'HatchNotificationService';
const SHARED_GROUP_SUFFIX = 'app.hatch.mobile.shared';
const SHARED_GROUP = `$(AppIdentifierPrefix)${SHARED_GROUP_SUFFIX}`;

// Decrypts Hatch's end-to-end encrypted pushes. Apple only ever sees the
// placeholder alert and ciphertext; anything that fails authentication is
// shown as unverified with every sender-controlled field removed. The iOS
// client (clients/ios) builds the same file as its extension.
const SWIFT_SOURCE = path.join(
  __dirname,
  '../../clients/ios/NotificationService/NotificationService.swift',
);

function extensionInfoPlist(version, buildNumber, filtering) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>$(DEVELOPMENT_LANGUAGE)</string>
  <key>CFBundleDisplayName</key>
  <string>Hatch Notifications</string>
  <key>CFBundleExecutable</key>
  <string>$(EXECUTABLE_NAME)</string>
  <key>CFBundleIdentifier</key>
  <string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>$(PRODUCT_NAME)</string>
  <key>CFBundlePackageType</key>
  <string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
  <key>CFBundleShortVersionString</key>
  <string>${version}</string>
  <key>CFBundleVersion</key>
  <string>${buildNumber}</string>
  <key>HatchSharedKeychainGroup</key>
  <string>${SHARED_GROUP}</string>
  <key>HatchNotificationFiltering</key>
  <${filtering ? 'true' : 'false'}/>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionPointIdentifier</key>
    <string>com.apple.usernotifications.service</string>
    <key>NSExtensionPrincipalClass</key>
    <string>$(PRODUCT_MODULE_NAME).NotificationService</string>
  </dict>
</dict>
</plist>
`;
}

function extensionEntitlements(apnsEnvironment, filtering) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>aps-environment</key>
  <string>${apnsEnvironment}</string>
  <key>keychain-access-groups</key>
  <array>
    <string>${SHARED_GROUP}</string>
  </array>${
    filtering
      ? `
  <key>com.apple.developer.usernotifications.filtering</key>
  <true/>`
      : ''
  }
</dict>
</plist>
`;
}

function withMainAppKeychain(config) {
  config = withEntitlementsPlist(config, (config) => {
    // Keep the app's own group first: it stays the default for every other
    // keychain item (session tokens never move into the shared group).
    const own = '$(AppIdentifierPrefix)$(PRODUCT_BUNDLE_IDENTIFIER)';
    const groups = Array.isArray(config.modResults['keychain-access-groups'])
      ? config.modResults['keychain-access-groups']
      : [];
    const next = [own, ...groups.filter((group) => group !== own)];
    if (!next.includes(SHARED_GROUP)) next.push(SHARED_GROUP);
    config.modResults['keychain-access-groups'] = next;
    return config;
  });
  return withInfoPlist(config, (config) => {
    config.modResults.HatchSharedKeychainGroup = SHARED_GROUP;
    return config;
  });
}

/**
 * High-priority pushes are time-sensitive: shown during Focus and Do Not
 * Disturb unless the user turns that off for Hatch. The capability needs no
 * Apple approval, unlike critical alerts; without it iOS shows them as
 * ordinary notifications. The extension keeps the level the push asked for.
 */
function withTimeSensitiveNotifications(config) {
  return withEntitlementsPlist(config, (config) => {
    config.modResults['com.apple.developer.usernotifications.time-sensitive'] =
      true;
    return config;
  });
}

function withExtensionFiles(config) {
  return withDangerousMod(config, [
    'ios',
    (config) => {
      const dir = path.join(config.modRequest.platformProjectRoot, TARGET);
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(
        SWIFT_SOURCE,
        path.join(dir, 'NotificationService.swift'),
      );
      fs.writeFileSync(
        path.join(dir, 'Info.plist'),
        extensionInfoPlist(
          config.version ?? '1.0.0',
          config.ios?.buildNumber ?? '1',
          config.extra?.notificationFiltering === true,
        ),
      );
      fs.writeFileSync(
        path.join(dir, `${TARGET}.entitlements`),
        extensionEntitlements(
          config.extra?.apnsEnvironment === 'production'
            ? 'production'
            : 'development',
          config.extra?.notificationFiltering === true,
        ),
      );
      return config;
    },
  ]);
}

function withExtensionTarget(config, { bundleIdentifier }) {
  return withXcodeProject(config, (config) => {
    const project = config.modResults;
    if (project.pbxTargetByName(TARGET)) return config;

    const objects = project.hash.project.objects;
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};

    // Info.plist and entitlements are referenced by build settings only; as
    // group files they would be copied into the bundle as resources.
    const group = project.addPbxGroup(
      ['NotificationService.swift'],
      TARGET,
      TARGET,
    );
    const mainGroup = project.getFirstProject().firstProject.mainGroup;
    project.addToPbxGroup(group.uuid, mainGroup);

    const target = project.addTarget(
      TARGET,
      'app_extension',
      TARGET,
      bundleIdentifier,
    );
    project.addBuildPhase(
      ['NotificationService.swift'],
      'PBXSourcesBuildPhase',
      'Sources',
      target.uuid,
    );
    project.addBuildPhase(
      [],
      'PBXResourcesBuildPhase',
      'Resources',
      target.uuid,
    );
    project.addBuildPhase(
      [],
      'PBXFrameworksBuildPhase',
      'Frameworks',
      target.uuid,
    );

    const mainSettings = Object.values(
      project.pbxXCBuildConfigurationSection(),
    ).find(
      (entry) =>
        entry?.buildSettings?.PRODUCT_BUNDLE_IDENTIFIER &&
        entry.buildSettings.PRODUCT_BUNDLE_IDENTIFIER.replaceAll('"', '') ===
          config.ios?.bundleIdentifier,
    )?.buildSettings;

    for (const entry of Object.values(
      project.pbxXCBuildConfigurationSection(),
    )) {
      if (entry?.buildSettings?.PRODUCT_NAME !== `"${TARGET}"`) continue;
      Object.assign(entry.buildSettings, {
        INFOPLIST_FILE: `${TARGET}/Info.plist`,
        CODE_SIGN_ENTITLEMENTS: `${TARGET}/${TARGET}.entitlements`,
        CODE_SIGN_STYLE: 'Automatic',
        IPHONEOS_DEPLOYMENT_TARGET:
          config.ios?.deploymentTarget ??
          mainSettings?.IPHONEOS_DEPLOYMENT_TARGET ??
          '16.4',
        SWIFT_VERSION: '5.0',
        TARGETED_DEVICE_FAMILY: '"1,2"',
        GENERATE_INFOPLIST_FILE: 'NO',
        ...(mainSettings?.DEVELOPMENT_TEAM
          ? { DEVELOPMENT_TEAM: mainSettings.DEVELOPMENT_TEAM }
          : {}),
      });
    }
    return config;
  });
}

/** Adds the iOS Notification Service Extension that decrypts Hatch pushes. */
module.exports = function withNotificationServiceExtension(config) {
  const bundleIdentifier = `${config.ios?.bundleIdentifier ?? 'app.hatch.mobile'}.NotificationService`;
  config = withMainAppKeychain(config);
  config = withTimeSensitiveNotifications(config);
  config = withExtensionFiles(config);
  config = withExtensionTarget(config, { bundleIdentifier });
  return config;
};

module.exports.SWIFT_SOURCE = SWIFT_SOURCE;
