import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { SWIFT_SOURCE } =
  require('./with-notification-service-extension.cjs') as {
    SWIFT_SOURCE: string;
  };

describe('the Notification Service Extension plugin', () => {
  it("ships the iOS client's extension, which an EAS build uploads", () => {
    // One source for both apps: a prebuild copies the iOS client's file.
    expect(existsSync(SWIFT_SOURCE)).toBe(true);
    expect(readFileSync(SWIFT_SOURCE, 'utf8')).toContain(
      'final class NotificationService: UNNotificationServiceExtension',
    );
    const easignore = readFileSync(
      new URL('../../.easignore', import.meta.url),
      'utf8',
    ).split('\n');
    expect(easignore).toContain(
      '!/clients/ios/NotificationService/NotificationService.swift',
    );
  });
});
