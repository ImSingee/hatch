/**
 * The instance's platform UI build takes the UI's grant from one place,
 * `platformUiCapabilities` (`packages/hatch-platform-ui/scripts/prepare.ts`):
 * a grant added there reaches the package input the instance signs, in
 * whatever form `nsh publish` writes it, and makes a new build.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { packageToolsAvailable } from '../src/server/apps/native/test-fixtures/package-source';
import { NATIVE_PACKAGE_INPUT_DIR } from '../src/server/apps/native/nshpkg';
import { buildPlatformUi } from './build-platform-ui';

const grant = vi.hoisted(() => ({
  /** Added to `platformUiCapabilities`: what the UI is meant to have. */
  extra: {} as Record<string, unknown>,
  /** Added to `nsh.json` alone: a package declaring more than intended. */
  declaredExtra: {} as Record<string, unknown>,
}));

vi.mock('../sdk-internal/ui/gallery/prepare.ts', async (load) => {
  const actual =
    await load<typeof import('../sdk-internal/ui/gallery/prepare.ts')>();
  return {
    ...actual,
    prepareAppRoot: (
      root: string,
      app: Parameters<typeof actual.prepareAppRoot>[1],
    ) =>
      actual.prepareAppRoot(root, {
        ...app,
        capabilities: { ...app.capabilities, ...grant.declaredExtra },
      }),
  };
});

vi.mock('../packages/hatch-platform-ui/scripts/prepare.ts', async (load) => {
  const actual =
    await load<
      typeof import('../packages/hatch-platform-ui/scripts/prepare.ts')
    >();
  return {
    ...actual,
    platformUiCapabilities: () => ({
      ...actual.platformUiCapabilities(),
      ...grant.extra,
    }),
  };
});

describe.skipIf(!packageToolsAvailable())('the platform UI build', () => {
  const work = fs.mkdtemp(path.join(os.tmpdir(), 'platform-ui-grant-'));
  afterAll(async () => fs.rm(await work, { recursive: true, force: true }));

  async function declared(out: string) {
    const input = JSON.parse(
      await fs.readFile(
        path.join(out, NATIVE_PACKAGE_INPUT_DIR, 'package-input.json'),
        'utf8',
      ),
    ) as { capabilities: Record<string, unknown> };
    return input.capabilities;
  }

  it('signs a grant added to the platform UI with no other edit', async () => {
    const dir = await work;
    grant.extra = {};
    grant.declaredExtra = {};
    const before = await buildPlatformUi(path.join(dir, 'before'));
    // `nsh publish` adds the empty `hosts` the grant leaves out.
    expect((await declared(path.join(dir, 'before'))).webview).toEqual({
      hosts: [],
      runtimeOrigin: true,
    });

    // Written as a person would; `nsh publish` drops the `false`.
    grant.extra = {
      webview: {
        hosts: ['widgets.example.test'],
        runtimeOrigin: true,
        input: false,
      },
    };
    const after = await buildPlatformUi(path.join(dir, 'after'));
    const capabilities = await declared(path.join(dir, 'after'));
    expect(capabilities.webview).toEqual({
      hosts: ['widgets.example.test'],
      runtimeOrigin: true,
    });
    expect(capabilities.network).toEqual({ hosts: ['*'], http: [] });
    // Another input: the instance serves it as a new build.
    expect(after.inputDigest).not.toBe(before.inputDigest);
  }, 600_000);

  it('refuses a package that declares more than the platform UI grants', async () => {
    const dir = await work;
    grant.extra = {};
    // One more grant, and a section that grants by being there.
    for (const [name, extra] of Object.entries({
      clipboard: { clipboard: true },
      windows: { windows: {} },
    })) {
      grant.declaredExtra = extra;
      await expect(buildPlatformUi(path.join(dir, name))).rejects.toThrow(
        `declared other capabilities than nsh.json grants (more at ${name})`,
      );
      await expect(fs.stat(path.join(dir, name))).rejects.toThrow('ENOENT');
    }
    grant.declaredExtra = {};
  }, 600_000);
});
