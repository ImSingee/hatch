import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { SWIFT_SOURCE } =
  require('./with-notification-service-extension.cjs') as {
    SWIFT_SOURCE: string;
  };

const root = fileURLToPath(new URL('../../', import.meta.url));

/** Whether an EAS build's upload leaves the file out (`.easignore`). */
function leftOut(file: string): boolean {
  const { status } = spawnSync(
    'git',
    [
      '-c',
      'core.excludesFile=.easignore',
      'check-ignore',
      '--no-index',
      '--quiet',
      file,
    ],
    { cwd: root },
  );
  if (status !== 0 && status !== 1)
    throw new Error(`git check-ignore: ${status}`);
  return status === 0;
}

describe('the Notification Service Extension plugin', () => {
  it("ships the iOS client's extension, which an EAS build uploads", () => {
    // One source for both apps: a prebuild copies the iOS client's file.
    expect(existsSync(SWIFT_SOURCE)).toBe(true);
    expect(readFileSync(SWIFT_SOURCE, 'utf8')).toContain(
      'final class NotificationService: UNNotificationServiceExtension',
    );
    expect(
      leftOut('clients/ios/NotificationService/NotificationService.swift'),
    ).toBe(false);
    expect(leftOut('clients/android/README.md')).toBe(true);
  });
});
