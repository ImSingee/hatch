/**
 * Signed native packages on a real PostgreSQL server: the activation counter
 * grows in the transactions that make a deployment live, the instance's keys
 * are created once however many processes race, and the package and trust
 * RPCs serve every credential without exposing a private key. Built and
 * signed with the real pinned `nsh` and `hatch-nshpkg`.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createConnectTransport } from '@connectrpc/connect-web';
import postgres from 'postgres';
import { ulid } from 'ulid';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deploymentArtifactDir } from '~agent/paths';
import type { PublicApiContext } from '../../platform-api/auth';
import { NSH_VERSION } from './nsh-toolchain';
import {
  packageToolsAvailable,
  writePackageSource,
} from './test-fixtures/package-source';

const adminUrl = process.env.HATCH_POSTGRES_TEST_DATABASE_URL;

const fixture = vi.hoisted(() => ({
  credential: undefined as PublicApiContext | undefined,
}));
// Before any module reads it: every path of the platform (keys, artifacts,
// packages) is below this directory. A parent of it is a symlink, as `/var`
// is above a data directory in macOS's temporary directory, so builds must
// hold their source boundary on real paths.
const dataDir = await vi.hoisted(async () => {
  const { mkdirSync, mkdtempSync, symlinkSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const base = mkdtempSync(`${tmpdir()}/hatch-packages-pg-`);
  mkdirSync(`${base}/real/data`, { recursive: true });
  symlinkSync(`${base}/real`, `${base}/linked`);
  const dir = `${base}/linked/data`;
  process.env.HATCH_DATA_DIR = dir;
  return dir;
});

// The App repository is not under test: releases record a tag, rollbacks
// move master to it.
vi.mock('../git', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../git')>()),
  publishDeploymentSource: async (
    _id: string,
    commit: string,
    version: number,
  ) => ({ tag: `deploy/v${version}`, commit, repoPath: '/repo' }),
  deleteDeploymentTag: async () => {},
  moveMasterToDeploymentTag: async () => 'a'.repeat(40),
}));
vi.mock('../../platform-api/auth', async () => {
  const { publicApiError } = await import('../../platform-api/errors');
  return {
    authenticatePublicApi: async () => {
      if (!fixture.credential) throw publicApiError('UNAUTHORIZED');
      return fixture.credential;
    },
  };
});

const user = { id: 'u1', email: 'owner@example.test', name: 'Owner' };
const CREDENTIALS: Record<string, PublicApiContext> = {
  session: {
    run: null,
    session: { id: 's1', expiresAt: new Date(Date.now() + 60_000) },
    status: {
      authenticated: true,
      credentialType: 'session',
      authority: 'platform',
      expiresAt: null,
      user,
    },
  },
  'api-key': {
    run: null,
    status: {
      authenticated: true,
      credentialType: 'api-key',
      authority: 'platform',
      expiresAt: null,
      user,
      key: { id: 'k1', name: null },
    },
  },
  run: {
    run: { runId: 'r1', sessionId: 'as1', runnerId: 'rn1' },
  } as PublicApiContext,
};

/** The public error code a call fails with, as the CLI reads it. */
async function failure(call: Promise<unknown>): Promise<string | null> {
  const { publicError } =
    await import('../../../../packages/hatch-cli/src/client');
  return call.then(
    () => null,
    (error: unknown) => publicError(error).code,
  );
}

/**
 * What the App reads as `packageBuild()` in the web player: the player's
 * launch parameters from the page `/app/<slug>/embed/` serves now.
 */
async function webPackageBuild(appId: string): Promise<number | null> {
  const { serveAppAppFile } = await import('../serve-app');
  const { launchParams } =
    await import('../../../../sdk-internal/app/src/native-player');
  const response = await serveAppAppFile(appId, '', 'viewer');
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-cache');
  const page = await response.text();
  const meta = /<meta name="hatch-package-build" content="([^"]*)">/.exec(page);
  return launchParams('', '', meta?.[1] ?? null).packageBuild ?? null;
}

type Verified = {
  ok: boolean;
  error?: string;
  app?: { build: number };
  capabilities?: unknown;
  files?: { path: string; kind: string; sha256: string }[];
};

describe.skipIf(!adminUrl || !packageToolsAvailable())(
  'Signed native packages on PostgreSQL',
  () => {
    const database = `hatch_packages_${process.pid}_${Date.now()}`;
    let admin: postgres.Sql;
    let platform: typeof import('~/db');
    let deploy: typeof import('../deploy');
    let manage: typeof import('../manage');
    let keys: typeof import('./signing-keys');
    let nshpkg: typeof import('./nshpkg');
    let build: typeof import('../build');
    let packages: typeof import('./packages');
    let nshConfig: typeof import('./nsh-config');
    /** The second "process" of the key races; closed at the end. */
    let otherDb: typeof import('~/db') | undefined;
    let otherKeys: typeof import('./signing-keys');
    /** The App the deploy test made live, and its last package. */
    let packaged: { appId: string; file: string; trustState: string };
    let client: ReturnType<
      typeof import('../../../../packages/hatch-cli/src/client').cliClient
    >;

    beforeAll(async () => {
      admin = postgres(adminUrl!, { max: 1, onnotice: () => {} });
      await admin.unsafe(`create database "${database}"`);
      const target = new URL(adminUrl!);
      target.pathname = `/${database}`;
      vi.stubEnv('DATABASE_URL', target.toString());
      vi.stubEnv('SECRET', 'packages-test-secret-at-least-32-characters');
      vi.stubEnv('APP_URL', 'https://hatch.example.test');
      const { runMigrations } = await import('~/db/migrate');
      await runMigrations();
      platform = await import('~/db');
      deploy = await import('../deploy');
      manage = await import('../manage');
      keys = await import('./signing-keys');
      nshpkg = await import('./nshpkg');
      build = await import('../build');
      packages = await import('./packages');
      nshConfig = await import('./nsh-config');
      const { handlePlatformApiRequest } =
        await import('../../platform-api/http');
      const { cliClient } =
        await import('../../../../packages/hatch-cli/src/client');
      client = cliClient(
        createConnectTransport({
          baseUrl: 'https://hatch.example.test/api/rpc',
          useBinaryFormat: true,
          fetch: async (input, init) =>
            handlePlatformApiRequest(new Request(input, init)),
        }),
      );
    }, 120_000);

    afterAll(async () => {
      await platform?.db.$client.end({ timeout: 1 });
      await otherDb?.db.$client.end({ timeout: 1 });
      await admin?.unsafe(`drop database if exists "${database}" with (force)`);
      await admin?.end();
      await fs.rm(path.dirname(path.dirname(dataDir)), {
        recursive: true,
        force: true,
      });
      vi.unstubAllEnvs();
    }, 30_000);

    it('creates one key set however many processes race to create it', async () => {
      // Separate module instances stand for separate platform processes:
      // each has its own pool and no shared in-process state.
      vi.resetModules();
      otherKeys = await import('./signing-keys');
      const states = await Promise.all([
        keys.ensureSigningKeys(),
        otherKeys.ensureSigningKeys(),
        keys.ensureSigningKeys(),
        otherKeys.ensureSigningKeys(),
      ]);
      expect(new Set(states.map((state) => state.rootKeyId)).size).toBe(1);
      expect(
        new Set(states.map((state) => state.activeReleaseKeyId)).size,
      ).toBe(1);
      const entries = await fs.readdir(dataDir);
      expect(entries.filter((name) => name.startsWith('keys'))).toEqual([
        'keys',
      ]);
      const dir = keys.signingKeysDir();
      expect((await fs.stat(dir)).mode & 0o777).toBe(0o700);
      const release = keys.activeReleaseKeyFiles(states[0]);
      for (const secret of [path.join(dir, 'root.secret'), release.secret]) {
        expect((await fs.stat(secret)).mode & 0o777).toBe(0o600);
      }
      otherDb = await import('~/db');
    }, 60_000);

    it('signs each activation with a new build: deploy, deploy, roll back, deploy', async () => {
      const appId = ulid().toLowerCase();
      await platform.db.insert(platform.schema.apps).values({
        id: appId,
        slug: 'package-demo',
        name: 'Package demo',
      });
      const { buildApp } = build;
      const built: Record<string, Awaited<ReturnType<typeof buildApp>>> = {};
      const artifacts: Record<string, string> = {};
      const deploymentIds = { A: ulid(), B: ulid(), C: ulid() };
      for (const [label, deploymentId] of Object.entries(deploymentIds)) {
        const sourceDir = path.join(dataDir, `src-${label}`);
        await writePackageSource(sourceDir, {
          id: appId,
          name: 'Package demo',
          title: `Version ${label}`,
        });
        artifacts[label] = path.join(dataDir, `artifact-${label}`);
        built[label] = await buildApp(appId, {
          sourceDir,
          outputDir: artifacts[label],
          deploymentId,
        });
      }
      const release = (label: 'A' | 'B' | 'C') =>
        deploy.releaseDeployment(appId, {
          deploymentId: deploymentIds[label],
          sourceCommit: 'a'.repeat(40),
          message: `Release ${label}`,
          buildOrigin: 'builder',
          produce: async (outputDir) => {
            await fs.cp(artifacts[label], outputDir, { recursive: true });
            return built[label];
          },
        });

      // Before any activation there is no package to get.
      fixture.credential = CREDENTIALS.session;
      expect(await failure(client.apps.nativePackage.get({ id: appId }))).toBe(
        'APP_NOT_DEPLOYED',
      );

      const files: string[] = [];
      const steps = [
        ['session', () => release('A')],
        ['api-key', () => release('B')],
        [
          'run',
          async () => {
            // Version 1 was deployed before an NSH upgrade: another
            // nsh-package release extracted its input. Rolling back to it
            // still packs that input, bytecode included.
            const input = path.join(
              deploymentArtifactDir(appId, deploymentIds.A),
              nshpkg.NATIVE_PACKAGE_INPUT_DIR,
              'package-input.json',
            );
            const description = JSON.parse(await fs.readFile(input, 'utf8'));
            await fs.writeFile(
              input,
              JSON.stringify({ ...description, nshPackage: '0.6.1' }),
            );
            return manage.rollbackAppToVersion(appId, 1);
          },
        ],
        ['session', () => release('C')],
      ] as const;
      const versions = [1, 2, 1, 3];
      for (const [credential, activate] of steps) {
        await activate();
        // Every credential type may fetch it, the Agent's Run included.
        fixture.credential = CREDENTIALS[credential];
        const { package: description, bytes } =
          await client.apps.nativePackage.get({ id: appId });
        expect(description).toMatchObject({
          appId,
          build: files.length + 1,
          version: versions[files.length],
          nshAppId: expect.stringMatching(/^dev\.hatch\.app\./),
          nshVersion: NSH_VERSION,
          size: bytes.length,
          bytecode: true,
        });
        // The web player's page names the same build, so the App reads it
        // from packageBuild() there too.
        expect(await webPackageBuild(appId)).toBe(files.length + 1);
        const file = path.join(dataDir, `package-${files.length + 1}.nshpkg`);
        await fs.writeFile(file, bytes);
        files.push(file);
      }
      const app = await platform.db.query.apps.findFirst({
        where: { id: appId },
        columns: { activationSeq: true },
      });
      expect(app?.activationSeq).toBe(4);

      // A shell trusting the instance's root accepts all three in order.
      const trust = await client.apps.nativePackage.trust();
      const root = path.join(dataDir, 'trusted-root.pub');
      await fs.writeFile(root, trust.roots[0].publicKey);
      const revocations = path.join(dataDir, 'trusted-revocations.json');
      await fs.writeFile(revocations, trust.revocations!.signed);
      const { results } = await nshpkg.runNshpkg<{ results: Verified[] }>([
        'verify',
        '--root',
        root,
        '--revocations',
        revocations,
        '--state',
        path.join(dataDir, 'shell-trust'),
        ...files,
      ]);
      expect(results.map((result) => [result.ok, result.app?.build])).toEqual([
        [true, 1],
        [true, 2],
        [true, 3],
        [true, 4],
      ]);
      // The rollback ships version A's code byte for byte; B's differs.
      expect(results[2].files).toEqual(results[0].files);
      const source = (result: Verified) =>
        result.files?.find((file) => file.kind === 'source')?.sha256;
      expect(source(results[1])).not.toBe(source(results[0]));
      // Its capabilities are the platform's, whatever the build declared.
      for (const result of results) {
        expect(result.capabilities).toEqual(
          nshConfig.nativePackageCapabilities({ app: { runtime: 'native' } }),
        );
      }
      // An older build is refused once a newer one was accepted.
      const replay = await nshpkg.runNshpkg<{ results: Verified[] }>([
        'verify',
        '--root',
        root,
        '--state',
        path.join(dataDir, 'shell-trust'),
        files[1],
      ]);
      expect(replay.results[0]).toMatchObject({ ok: false });
      expect(replay.results[0].error).toContain('older than build 4');
      packaged = {
        appId,
        file: files[3],
        trustState: path.join(dataDir, 'shell-trust'),
      };

      // A package already signed is served without the signing tool.
      const configured = process.env.HATCH_NSHPKG_BIN;
      vi.stubEnv('HATCH_NSHPKG_BIN', path.join(dataDir, 'no-hatch-nshpkg'));
      nshpkg.resetNshpkgBinary();
      try {
        await expect(packages.liveNativePackage(appId)).resolves.toMatchObject({
          build: 4,
          bytecode: true,
        });
      } finally {
        vi.stubEnv('HATCH_NSHPKG_BIN', configured);
        nshpkg.resetNshpkgBinary();
      }

      // An App that was never deployed has no package.
      const draftId = ulid().toLowerCase();
      await platform.db.insert(platform.schema.apps).values({
        id: draftId,
        slug: 'draft-demo',
        name: 'Draft demo',
      });
      await expect(packages.liveNativePackage(draftId)).rejects.toMatchObject({
        code: 'nativePackages.appNotDeployed',
      });
    }, 600_000);

    it('declares the native capabilities the manifest declares; shells get the granted ones', async () => {
      const appId = ulid().toLowerCase();
      await platform.db.insert(platform.schema.apps).values({
        id: appId,
        slug: 'native-demo',
        name: 'Native demo',
      });
      const native = [
        { id: 'health', params: { types: ['steps', 'sleep'] } },
        'widget',
      ];
      const sourceDir = path.join(dataDir, 'src-native');
      await writePackageSource(sourceDir, {
        id: appId,
        name: 'Native demo',
        title: 'Native',
        native,
      });
      const deploymentId = ulid();
      const artifact = path.join(dataDir, 'artifact-native');
      const built = await build.buildApp(appId, {
        sourceDir,
        outputDir: artifact,
        deploymentId,
      });
      await deploy.releaseDeployment(appId, {
        deploymentId,
        sourceCommit: 'b'.repeat(40),
        message: 'Native',
        buildOrigin: 'builder',
        produce: async (outputDir) => {
          await fs.cp(artifact, outputDir, { recursive: true });
          return built;
        },
      });
      fixture.credential = CREDENTIALS.session;
      const { bytes } = await client.apps.nativePackage.get({ id: appId });
      const file = path.join(dataDir, 'package-native.nshpkg');
      await fs.writeFile(file, bytes);
      const trust = await client.apps.nativePackage.trust();
      const root = path.join(dataDir, 'native-root.pub');
      await fs.writeFile(root, trust.roots[0].publicKey);
      const { results } = await nshpkg.runNshpkg<{ results: Verified[] }>([
        'verify',
        '--root',
        root,
        file,
      ]);
      expect(results[0].ok).toBe(true);
      expect(
        (results[0].capabilities as { host: string[] }).host.slice(-2),
      ).toEqual(['hatch.native.health.*', 'hatch.native.widget.*']);

      // Shells get only what is granted, for the params in effect.
      const shellGrants = async () =>
        (
          (await client.apps.get({ id: appId })).frontend as {
            nativeGrants: unknown[];
          }
        ).nativeGrants;
      expect(await shellGrants()).toEqual([]);
      fixture.credential = CREDENTIALS.run;
      await client.apps.native.grant({
        id: appId,
        capability: 'health',
        params: { types: ['steps'] },
      });
      expect(await shellGrants()).toEqual([
        { capability: 'health', params: { types: ['steps'] } },
      ]);
      const listed = await client.apps.native.list({ id: appId });
      expect(listed.capabilities).toMatchObject([
        {
          capability: 'health',
          state: 'granted',
          sensitive: true,
          declaredParams: { types: ['sleep', 'steps'] },
          grant: { grantedBy: 'agent' },
        },
        { capability: 'widget', state: 'ungranted', sensitive: false },
      ]);
    }, 600_000);

    it('returns only public trust material to every credential', async () => {
      const dir = keys.signingKeysDir();
      const state = (await keys.readSigningKeys())!;
      const secrets = [
        (await fs.readFile(path.join(dir, 'root.secret'), 'utf8')).trim(),
        (
          await fs.readFile(keys.activeReleaseKeyFiles(state).secret, 'utf8')
        ).trim(),
      ];
      for (const credential of Object.values(CREDENTIALS)) {
        fixture.credential = credential;
        const trust = await client.apps.nativePackage.trust();
        expect(trust).toMatchObject({
          initialized: true,
          appIdPattern: 'dev.hatch.app.*',
          roots: [{ keyId: state.rootKeyId }],
          releaseKeys: [
            {
              keyId: state.activeReleaseKeyId,
              apps: ['dev.hatch.app.*'],
              active: true,
              revoked: false,
            },
          ],
          revocations: { sequence: 1, keyIds: [], packageSha256s: [] },
        });
        const text = JSON.stringify(trust);
        for (const secret of secrets) expect(text).not.toContain(secret);
      }
      fixture.credential = undefined;
      expect(await failure(client.apps.nativePackage.trust())).toBe(
        'UNAUTHORIZED',
      );
    }, 60_000);

    it('rotates the release key, also concurrently, and revokes old keys', async () => {
      const { appId, file: oldPackage, trustState } = packaged;
      const verify = async (revocations: string, ...files: string[]) => {
        const trusted = await client.apps.nativePackage.trust();
        const root = path.join(dataDir, 'rotation-root.pub');
        await fs.writeFile(root, trusted.roots[0].publicKey);
        const list = path.join(dataDir, `rotation-${ulid()}.json`);
        await fs.writeFile(list, revocations);
        const { results } = await nshpkg.runNshpkg<{ results: Verified[] }>([
          'verify',
          '--root',
          root,
          '--revocations',
          list,
          '--state',
          trustState,
          ...files,
        ]);
        return results;
      };
      const download = async (name: string) => {
        const { package: description, bytes } =
          await client.apps.nativePackage.get({ id: appId });
        const file = path.join(dataDir, name);
        await fs.writeFile(file, bytes);
        return { description, file };
      };
      fixture.credential = CREDENTIALS.session;
      const before = (await keys.readSigningKeys())!;
      const oldKey = before.activeReleaseKeyId;

      // Rotations racing on two platform processes and through the RPC
      // (each credential type) end with every new key recorded, one chain
      // of replacements and one active key.
      fixture.credential = CREDENTIALS.run;
      const rotations = await Promise.all([
        keys.rotateReleaseKey({ revokePrevious: false }),
        otherKeys.rotateReleaseKey({ revokePrevious: false }),
        client.apps.nativePackage.rotateKey({ revokePrevious: false }),
        keys.rotateReleaseKey({ revokePrevious: false }),
      ]);
      const created = rotations.map((rotation) => rotation.keyId);
      expect(new Set(created).size).toBe(4);
      const state = (await keys.readSigningKeys())!;
      expect(state.releaseKeys.map((key) => key.id).sort()).toEqual(
        [oldKey, ...created].sort(),
      );
      const previous = rotations.map((rotation) => rotation.previousKeyId);
      expect(new Set(previous).size).toBe(4);
      expect(previous).toContain(oldKey);
      expect(created.filter((id) => !previous.includes(id))).toEqual([
        state.activeReleaseKeyId,
      ]);
      const dir = keys.signingKeysDir();
      for (const id of created) {
        expect(
          (await fs.stat(path.join(dir, 'release', `${id}.secret`))).mode &
            0o777,
        ).toBe(0o600);
      }
      const trust = await client.apps.nativePackage.trust();
      expect(trust.releaseKeys.filter((key) => key.active)).toEqual([
        expect.objectContaining({ keyId: state.activeReleaseKeyId }),
      ]);
      expect(trust.revocations?.sequence).toBe(1);

      // The live package is signed again with the new key at the same
      // build, which a shell that accepted the old one takes; the old key's
      // package still verifies until the key is revoked.
      fixture.credential = CREDENTIALS['api-key'];
      const rotated = await download('rotated.nshpkg');
      expect(rotated.description).toMatchObject({
        build: 4,
        keyId: state.activeReleaseKeyId,
      });
      expect(
        (await verify(trust.revocations!.signed, oldPackage, rotated.file)).map(
          (result) => [result.ok, result.app?.build],
        ),
      ).toEqual([
        [true, 4],
        [true, 4],
      ]);
      expect(await fs.readdir(packages.appNativePackagesDir(appId))).toEqual([
        `4-${rotated.description.deploymentId}-nsh${NSH_VERSION}-${state.activeReleaseKeyId}.nshpkg`,
      ]);

      // Revoking: never the active key, never one this instance lacks, and
      // once per key (any credential).
      fixture.credential = CREDENTIALS.run;
      expect(
        await failure(
          client.apps.nativePackage.revokeKey({
            keyId: state.activeReleaseKeyId,
          }),
        ),
      ).toBe('RELEASE_KEY_ACTIVE');
      expect(
        await failure(
          client.apps.nativePackage.revokeKey({ keyId: 'ffffffffffffffff' }),
        ),
      ).toBe('RELEASE_KEY_NOT_FOUND');
      expect(
        await failure(client.apps.nativePackage.revokeKey({ keyId: 'nope' })),
      ).toBe('BAD_REQUEST');
      const revoked = await client.apps.nativePackage.revokeKey({
        keyId: oldKey,
      });
      expect(revoked).toMatchObject({ keyId: oldKey, alreadyRevoked: false });
      expect(revoked.trust.revocations).toMatchObject({
        sequence: 2,
        keyIds: [oldKey],
      });
      expect(
        revoked.trust.releaseKeys.find((key) => key.keyId === oldKey),
      ).toMatchObject({ revoked: true, active: false });
      await expect(
        fs.access(path.join(dir, 'release', `${oldKey}.secret`)),
      ).rejects.toThrow(/ENOENT/);
      await fs.access(path.join(dir, 'release', `${oldKey}.cert`));
      fixture.credential = CREDENTIALS.session;
      const again = await client.apps.nativePackage.revokeKey({
        keyId: oldKey,
      });
      expect(again).toMatchObject({ alreadyRevoked: true });
      expect(again.trust.revocations?.sequence).toBe(2);

      // A shell that applies the list refuses the old key's package and
      // keeps the new one.
      const afterRevoke = await verify(
        revoked.trust.revocations!.signed,
        oldPackage,
        rotated.file,
      );
      expect(afterRevoke[0]).toMatchObject({ ok: false });
      expect(afterRevoke[0].error).toMatch(/revoked/i);
      expect(afterRevoke[1]).toMatchObject({ ok: true, app: { build: 4 } });

      // A leaked active key: rotate and revoke it in one step. The next
      // list keeps every earlier entry.
      const leaked = state.activeReleaseKeyId;
      const replaced = await client.apps.nativePackage.rotateKey({
        revokePrevious: true,
      });
      expect(replaced).toMatchObject({
        previousKeyId: leaked,
        previousRevoked: true,
      });
      expect(replaced.trust.revocations?.sequence).toBe(3);
      expect(replaced.trust.revocations?.keyIds.sort()).toEqual(
        [oldKey, leaked].sort(),
      );
      const resigned = await download('resigned.nshpkg');
      expect(resigned.description).toMatchObject({
        build: 4,
        keyId: replaced.keyId,
      });
      const afterLeak = await verify(
        replaced.trust.revocations!.signed,
        rotated.file,
        resigned.file,
      );
      expect(afterLeak.map((result) => result.ok)).toEqual([false, true]);
    }, 300_000);

    /**
     * Run `body` with the platform using the real `hatch-nshpkg` behind a
     * shell wrapper: `when` is shell code run before the real tool, with
     * `$GATE` naming a private directory the test uses to steer it.
     */
    const withWrappedNshpkg = async (
      name: string,
      when: string,
      body: (gate: string) => Promise<void>,
    ) => {
      const gate = path.join(dataDir, name);
      await fs.mkdir(gate);
      const configured = process.env.HATCH_NSHPKG_BIN;
      const real = nshpkg.nshpkgBinary();
      const wrapper = path.join(gate, 'hatch-nshpkg');
      await fs.writeFile(
        wrapper,
        ['#!/bin/sh', `GATE='${gate}'`, when, `exec '${real}' "$@"`, ''].join(
          '\n',
        ),
        { mode: 0o755 },
      );
      vi.stubEnv('HATCH_NSHPKG_BIN', wrapper);
      nshpkg.resetNshpkgBinary();
      try {
        await body(gate);
      } finally {
        vi.stubEnv('HATCH_NSHPKG_BIN', configured);
        nshpkg.resetNshpkgBinary();
      }
    };

    it('serves a package being signed while a rotation revokes its key', async () => {
      const { appId } = packaged;
      // The first `pack` waits at a gate until the test lets it go, so the
      // rotation lands between choosing the key and reading its secret.
      await withWrappedNshpkg(
        'pack-gate',
        [
          'if [ "$1" = pack ] && [ -f "$GATE/armed" ]; then',
          '  rm -f "$GATE/armed"; : > "$GATE/waiting"',
          '  while [ ! -f "$GATE/go" ]; do sleep 0.05; done',
          'fi',
        ].join('\n'),
        async (gate) => {
          await fs.rm(packages.appNativePackagesDir(appId), {
            recursive: true,
            force: true,
          });
          await fs.writeFile(path.join(gate, 'armed'), '');
          fixture.credential = CREDENTIALS.session;
          // Observed from the start, so a failure below cannot leave it
          // rejecting unobserved or the pack waiting at the gate.
          const download = client.apps.nativePackage.get({ id: appId }).then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          );
          let rotation;
          try {
            await vi.waitFor(() => fs.access(path.join(gate, 'waiting')), {
              timeout: 30_000,
              interval: 50,
            });
            rotation = await keys.rotateReleaseKey({ revokePrevious: true });
          } finally {
            await fs.writeFile(path.join(gate, 'go'), '');
            await download;
          }
          const outcome = await download;
          if ('error' in outcome) throw outcome.error;
          expect(outcome.value.package).toMatchObject({
            build: 4,
            keyId: rotation.keyId,
          });
        },
      );
    }, 120_000);

    it('reports a rotation whose revocation failed as pending, then finishes it', async () => {
      const dir = keys.signingKeysDir();
      await withWrappedNshpkg(
        'revoke-fails',
        [
          'if [ "$1" = revoke ]; then',
          '  echo \'{"error":{"code":"internal","message":"no space left"}}\'',
          '  exit 1',
          'fi',
        ].join('\n'),
        async () => {
          const before = (await keys.readSigningKeys())!;
          const rotation = await keys.rotateReleaseKey({
            revokePrevious: true,
          });
          // The new key took effect; only the revocation is outstanding.
          expect(rotation).toMatchObject({
            previousKeyId: before.activeReleaseKeyId,
            previousRevoked: false,
            previousRevocationPending: true,
          });
          const state = (await keys.readSigningKeys())!;
          expect(state.activeReleaseKeyId).toBe(rotation.keyId);
          expect(state.pendingRevocations).toEqual([rotation.previousKeyId]);
          expect(rotation.trust.revocations!.keyIds).not.toContain(
            rotation.previousKeyId,
          );
          // While the revocation keeps failing, shells still read the trust
          // material (they need it to open any package): the read serves
          // the current key set and leaves the revocation pending.
          fixture.credential = CREDENTIALS.session;
          const served = await client.apps.nativePackage.trust();
          expect(served.releaseKeys).toContainEqual(
            expect.objectContaining({
              keyId: rotation.previousKeyId,
              active: false,
              revoked: false,
            }),
          );
          expect(served.releaseKeys).toContainEqual(
            expect.objectContaining({ keyId: rotation.keyId, active: true }),
          );
          expect((await keys.readSigningKeys())!.pendingRevocations).toEqual([
            rotation.previousKeyId,
          ]);
        },
      );
      // With the tool working again, the next trust read revokes it.
      const state = (await keys.readSigningKeys())!;
      const leaked = state.pendingRevocations![0];
      const trust = await keys.runtimeTrust();
      expect(trust.revocations!.keyIds).toContain(leaked);
      await expect(
        fs.access(path.join(dir, 'release', `${leaked}.secret`)),
      ).rejects.toThrow(/ENOENT/);
      expect((await keys.readSigningKeys())!.pendingRevocations).toBe(
        undefined,
      );
    }, 120_000);

    it('finishes a pending revocation whose list was already written', async () => {
      const dir = keys.signingKeysDir();
      const rotation = await keys.rotateReleaseKey({ revokePrevious: false });
      const revoked = await keys.revokeReleaseKey(rotation.previousKeyId);
      const sequence = revoked.trust.revocations!.sequence;
      // The list names the key and the state still lists it as pending: the
      // change stopped after the list's rename, before its cleanup.
      const state = (await keys.readSigningKeys())!;
      const secret = path.join(
        dir,
        'release',
        `${rotation.previousKeyId}.secret`,
      );
      await fs.writeFile(secret, 'left behind', { mode: 0o600 });
      await fs.writeFile(
        path.join(dir, 'state.json'),
        JSON.stringify({
          ...state,
          pendingRevocations: [rotation.previousKeyId],
        }),
      );
      const trust = await keys.runtimeTrust();
      // No new list: the one written is kept and the cleanup finished.
      expect(trust.revocations!.sequence).toBe(sequence);
      expect(trust.revocations!.keyIds).toContain(rotation.previousKeyId);
      await expect(fs.access(secret)).rejects.toThrow(/ENOENT/);
      expect((await keys.readSigningKeys())!.pendingRevocations).toBe(
        undefined,
      );
    }, 60_000);

    it('rotates only while the expected key is active, so a retry is safe', async () => {
      fixture.credential = CREDENTIALS['api-key'];
      const active = (await keys.readSigningKeys())!.activeReleaseKeyId;
      expect(
        await failure(
          client.apps.nativePackage.rotateKey({
            revokePrevious: false,
            expectedActiveKeyId: 'ffffffffffffffff',
          }),
        ),
      ).toBe('RELEASE_KEY_CHANGED');
      expect((await keys.readSigningKeys())!.activeReleaseKeyId).toBe(active);
      const rotation = await client.apps.nativePackage.rotateKey({
        revokePrevious: true,
        expectedActiveKeyId: active,
      });
      expect(rotation).toMatchObject({
        previousKeyId: active,
        previousRevoked: true,
      });
      // The same command again, as after a failure whose rotation took
      // effect: refused, so the new key is neither replaced nor revoked.
      expect(
        await failure(
          client.apps.nativePackage.rotateKey({
            revokePrevious: true,
            expectedActiveKeyId: active,
          }),
        ),
      ).toBe('RELEASE_KEY_CHANGED');
      const after = (await keys.readSigningKeys())!;
      expect(after.activeReleaseKeyId).toBe(rotation.keyId);
      expect((await keys.runtimeTrust()).revocations!.keyIds).not.toContain(
        rotation.keyId,
      );
    }, 60_000);

    it('keeps packages it does not know to be older when it prunes', async () => {
      const { appId } = packaged;
      fixture.credential = CREDENTIALS.session;
      const { package: live } = await client.apps.nativePackage.get({
        id: appId,
      });
      const state = (await keys.readSigningKeys())!;
      const older = state.releaseKeys[0].id;
      const dir = packages.appNativePackagesDir(appId);
      const name = (build: number, key: string) =>
        `${build}-${live.deploymentId}-nsh${NSH_VERSION}-${key}.nshpkg`;
      // Another process's package for a key this one has not seen yet, and
      // its newer activation, stay; the replaced key's copy goes.
      for (const file of [
        name(4, older),
        name(4, 'ffffffffffffffff'),
        name(5, live.keyId),
      ])
        await fs.writeFile(path.join(dir, file), 'other process');
      await client.apps.nativePackage.get({ id: appId });
      expect((await fs.readdir(dir)).sort()).toEqual(
        [
          name(4, live.keyId),
          name(4, 'ffffffffffffffff'),
          name(5, live.keyId),
        ].sort(),
      );
    }, 60_000);

    it('packs the live input again after an NSH upgrade', async () => {
      const { appId } = packaged;
      fixture.credential = CREDENTIALS.session;
      const { package: live } = await client.apps.nativePackage.get({
        id: appId,
      });
      const dir = packages.appNativePackagesDir(appId);
      const stem = `${live.build}-${live.deploymentId}`;
      const current = `${stem}-nsh${NSH_VERSION}-${live.keyId}.nshpkg`;
      // What an earlier platform release packed for the same build and key:
      // bytecode in its runtime's format, which this release's shells skip.
      const stale = 'packed by another release';
      for (const file of [
        `${stem}-${live.keyId}.nshpkg`,
        `${stem}-nsh0.0.1-${live.keyId}.nshpkg`,
      ])
        await fs.writeFile(path.join(dir, file), stale);
      await fs.rm(path.join(dir, current));
      const { package: served, bytes } = await client.apps.nativePackage.get({
        id: appId,
      });
      expect(Buffer.from(bytes).toString('latin1', 0, 4)).toBe('NSHP');
      expect(served).toMatchObject({ build: live.build, size: bytes.length });
      expect(served.sha256).not.toBe(
        createHash('sha256').update(stale).digest('hex'),
      );
      await expect(fs.access(path.join(dir, current))).resolves.toBeUndefined();
    }, 60_000);

    it('finishes an interrupted revocation when it is asked again', async () => {
      const dir = keys.signingKeysDir();
      const state = (await keys.readSigningKeys())!;
      const trust = await keys.runtimeTrust();
      const revoked = trust.revocations!.keyIds[0];
      // The list names the key, but the process stopped before it deleted
      // the secret and recorded the sequence.
      const secret = path.join(dir, 'release', `${revoked}.secret`);
      await fs.writeFile(secret, 'left behind', { mode: 0o600 });
      await fs.writeFile(
        path.join(dir, 'state.json'),
        JSON.stringify({ ...state, revocationSequence: 1 }),
      );
      const again = await keys.revokeReleaseKey(revoked);
      expect(again).toMatchObject({ keyId: revoked, alreadyRevoked: true });
      expect(again.trust.revocations?.sequence).toBe(
        trust.revocations!.sequence,
      );
      await expect(fs.access(secret)).rejects.toThrow(/ENOENT/);
      expect((await keys.readSigningKeys())!.revocationSequence).toBe(
        trust.revocations!.sequence,
      );
    }, 60_000);

    it('revokes a leaked key whose rotation stopped before revoking it', async () => {
      const dir = keys.signingKeysDir();
      const rotation = await keys.rotateReleaseKey({ revokePrevious: false });
      const leaked = rotation.previousKeyId;
      const before = (await keys.runtimeTrust()).revocations!;
      expect(before.keyIds).not.toContain(leaked);
      // `rotate --revoke-previous` stopped after it made the new key active:
      // the state names the leaked key as pending, the list does not yet.
      const state = (await keys.readSigningKeys())!;
      await fs.writeFile(
        path.join(dir, 'state.json'),
        JSON.stringify({ ...state, pendingRevocations: [leaked] }),
      );
      // The next read of the trust material, which shells fetch, revokes it.
      fixture.credential = CREDENTIALS.session;
      const trust = await client.apps.nativePackage.trust();
      expect(trust.revocations).toMatchObject({
        sequence: before.sequence + 1,
      });
      expect(trust.revocations!.keyIds).toContain(leaked);
      expect(
        trust.releaseKeys.find((key) => key.keyId === leaked),
      ).toMatchObject({ revoked: true, active: false });
      await expect(
        fs.access(path.join(dir, 'release', `${leaked}.secret`)),
      ).rejects.toThrow(/ENOENT/);
      const after = (await keys.readSigningKeys())!;
      expect(after.pendingRevocations ?? []).toEqual([]);
      expect(after.activeReleaseKeyId).toBe(rotation.keyId);
      // Asking again changes nothing more.
      expect((await keys.runtimeTrust()).revocations!.sequence).toBe(
        before.sequence + 1,
      );
    }, 60_000);
  },
);
