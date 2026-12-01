/**
 * The source boundary of browser and runtime bundles holds on real paths: a
 * source root reached through a symlink (a `HATCH_DATA_DIR` under one, such
 * as macOS's `/var` -> `/private/var`) bundles, and a symlink inside the root
 * that points out of it is still refused.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as esbuild from 'esbuild';
import { afterEach, describe, expect, it } from 'vitest';
import { sourceBoundaryPlugin } from './esbuild-plugins';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

/**
 * `<tmp>/real/app` holds the source, `<tmp>/real/outside/secret.js` sits
 * beside it, and `<tmp>/linked` points at `<tmp>/real`: the source root is
 * named through `<tmp>/linked/app`.
 */
async function linkedRoot(): Promise<{ root: string; tmp: string }> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hatch-boundary-'));
  dirs.push(tmp);
  await fs.mkdir(path.join(tmp, 'real', 'app', '.hatch'), { recursive: true });
  await fs.mkdir(path.join(tmp, 'real', 'outside'), { recursive: true });
  await fs.writeFile(
    path.join(tmp, 'real', 'outside', 'secret.js'),
    'export const secret = "outside";\n',
  );
  await fs.symlink(path.join(tmp, 'real'), path.join(tmp, 'linked'));
  return { root: path.join(tmp, 'linked', 'app'), tmp };
}

function bundle(root: string, entry: string, boundary: string) {
  return esbuild.build({
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    logLevel: 'silent',
    plugins: [sourceBoundaryPlugin(boundary)],
  });
}

describe('sourceBoundaryPlugin', () => {
  it('bundles a source root reached through a symlink, named either way', async () => {
    const { root } = await linkedRoot();
    await fs.writeFile(
      path.join(root, '.hatch', 'sdk.js'),
      'export const sdk = "sdk";\n',
    );
    await fs.writeFile(
      path.join(root, 'main.js'),
      'import { sdk } from "./.hatch/sdk.js";\nconsole.log(sdk);\n',
    );
    for (const boundary of [root, await fs.realpath(root)]) {
      const result = await bundle(root, './main.js', boundary);
      expect(result.outputFiles[0].text).toContain('"sdk"');
    }
  });

  it('still refuses a symlink in a linked root that points out of it', async () => {
    const { root, tmp } = await linkedRoot();
    await fs.symlink(
      path.join(tmp, 'real', 'outside'),
      path.join(root, 'escape'),
    );
    await fs.writeFile(
      path.join(root, 'main.js'),
      'import { secret } from "./escape/secret.js";\nconsole.log(secret);\n',
    );
    await fs.writeFile(
      path.join(root, 'up.js'),
      'import { secret } from "../outside/secret.js";\nconsole.log(secret);\n',
    );
    for (const boundary of [root, await fs.realpath(root)]) {
      await expect(bundle(root, './main.js', boundary)).rejects.toThrow(
        /must stay inside|resolves outside/,
      );
      await expect(bundle(root, './up.js', boundary)).rejects.toThrow(
        /must stay inside|resolves outside/,
      );
    }
  });
});
