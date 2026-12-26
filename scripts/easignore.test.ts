import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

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

it('uploads what the iOS client is built from, and no more', () => {
  const needed = [
    'pnpm-lock.yaml',
    'clients/ios/project.yml',
    'clients/ios/NotificationService/NotificationService.swift',
    'clients/phone-core/nsh-sdk.json',
    'clients/phone-core/ios/HatchAppCore/Package.swift',
    'packages/hatch-platform-ui/app/main.tsx',
    'sdk-internal/ui/src/index.ts',
  ];
  const others = [
    'src/router.tsx',
    'clients/android/README.md',
    'clients/phone-core/android/core/build.gradle',
    'clients/ios/credentials.json',
    'clients/ios/AuthKey.p8',
  ];

  expect([...needed, ...others].filter(leftOut)).toEqual(others);
});
