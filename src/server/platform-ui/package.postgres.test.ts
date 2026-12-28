/**
 * The platform UI package an instance serves, on a real PostgreSQL server:
 * built from `packages/hatch-platform-ui` by the instance's build, signed by
 * the release key that signs App packages, verifying against the same root
 * before and after a key rotation and refused once its key is revoked, with
 * a build number that never goes back, also when the instance is rolled
 * back. Every credential may fetch it. Built and signed with the real pinned
 * `nsh` and `hatch-nshpkg`.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createConnectTransport } from '@connectrpc/connect-web';
import postgres from 'postgres';
import { ulid } from 'ulid';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PublicApiContext } from '../platform-api/auth';
import { NSH_VERSION } from '../apps/native/nsh-toolchain';
import { packageToolsAvailable } from '../apps/native/test-fixtures/package-source';
import {
  PLATFORM_UI_NSH_APP_ID,
  readPlatformUiVersion,
} from '../../../packages/hatch-platform-ui/scripts/identity';
import { grantExcess } from '../../../packages/hatch-platform-ui/scripts/grant';
import { platformUiCapabilities } from '../../../packages/hatch-platform-ui/scripts/prepare';

const adminUrl = process.env.HATCH_POSTGRES_TEST_DATABASE_URL;

const fixture = vi.hoisted(() => ({
  credential: undefined as PublicApiContext | undefined,
  /** Holds the next `pack` until released, to interleave two requests. */
  packGate: undefined as
    | { entered: () => void; release: Promise<void> }
    | undefined,
}));
const dataDir = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(`${tmpdir()}/hatch-platform-ui-pg-`);
  process.env.HATCH_DATA_DIR = `${dir}/data`;
  return dir;
});

vi.mock('../platform-api/auth', async () => {
  const { publicApiError } = await import('../platform-api/errors');
  return {
    authenticatePublicApi: async () => {
      if (!fixture.credential) throw publicApiError('UNAUTHORIZED');
      return fixture.credential;
    },
  };
});

vi.mock('../apps/native/nshpkg', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../apps/native/nshpkg')>();
  return {
    ...actual,
    runNshpkg: async <T>(args: string[]): Promise<T> => {
      const gate = fixture.packGate;
      if (args[0] === 'pack' && gate) {
        fixture.packGate = undefined;
        gate.entered();
        await gate.release;
      }
      return actual.runNshpkg<T>(args);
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

type Verified = {
  ok: boolean;
  error?: string;
  app?: { id: string; name: string; version: string; build: number };
  capabilities?: unknown;
  keyId?: string;
};

describe.skipIf(!adminUrl || !packageToolsAvailable())(
  'The platform UI package on PostgreSQL',
  () => {
    const database = `hatch_platform_ui_${process.pid}_${Date.now()}`;
    let admin: postgres.Sql;
    let platform: typeof import('~/db');
    let keys: typeof import('../apps/native/signing-keys');
    let nshpkg: typeof import('../apps/native/nshpkg');
    let served: typeof import('./package');
    let client: ReturnType<
      typeof import('../../../packages/hatch-cli/src/client').cliClient
    >;
    /** Two instance builds of different commits. */
    const builds = {
      A: path.join(dataDir, 'build-a'),
      B: path.join(dataDir, 'build-b'),
    };

    /** The public error code a call fails with, as the CLI reads it. */
    async function failure(call: Promise<unknown>): Promise<string | null> {
      const { publicError } =
        await import('../../../packages/hatch-cli/src/client');
      return call.then(
        () => null,
        (error: unknown) => publicError(error).code,
      );
    }

    /** Download what the instance serves now into a file. */
    async function download(name: string) {
      const result = await client.server.platformUi({
        descriptionOnly: false,
      });
      const file = path.join(dataDir, name);
      await fs.writeFile(file, result.bytes);
      return { ...result, file };
    }

    /** Verify `files` in order as a host trusting the instance's root
     * would, keeping the builds it accepted in `state`. */
    async function verify(state: string, ...files: string[]) {
      const trust = await client.apps.nativePackage.trust();
      const root = path.join(dataDir, `root-${ulid()}.pub`);
      await fs.writeFile(root, trust.roots[0]!.publicKey);
      const revocations = path.join(dataDir, `revocations-${ulid()}.json`);
      await fs.writeFile(revocations, trust.revocations!.signed);
      const { results } = await nshpkg.runNshpkg<{ results: Verified[] }>([
        'verify',
        '--root',
        root,
        '--revocations',
        revocations,
        '--state',
        path.join(dataDir, state),
        ...files,
      ]);
      return results;
    }

    beforeAll(async () => {
      admin = postgres(adminUrl!, { max: 1, onnotice: () => {} });
      await admin.unsafe(`create database "${database}"`);
      const target = new URL(adminUrl!);
      target.pathname = `/${database}`;
      vi.stubEnv('DATABASE_URL', target.toString());
      vi.stubEnv('SECRET', 'platform-ui-test-secret-at-least-32-characters');
      vi.stubEnv('APP_URL', 'https://hatch.example.test');
      const { runMigrations } = await import('~/db/migrate');
      await runMigrations();
      platform = await import('~/db');
      keys = await import('../apps/native/signing-keys');
      nshpkg = await import('../apps/native/nshpkg');
      served = await import('./package');
      const { buildPlatformUi } =
        await import('../../../scripts/build-platform-ui');
      for (const [label, out] of Object.entries(builds)) {
        vi.stubEnv('HATCH_BUILD_COMMIT', label.toLowerCase().repeat(40));
        vi.stubEnv('HATCH_BUILD_COMMIT_TIME', '2026-12-08T00:00:00Z');
        await buildPlatformUi(out, { web: false });
      }
      vi.stubEnv('HATCH_BUILD_COMMIT', '');
      vi.stubEnv('HATCH_BUILD_COMMIT_TIME', '');
      const { handlePlatformApiRequest } = await import('../platform-api/http');
      const { cliClient } =
        await import('../../../packages/hatch-cli/src/client');
      client = cliClient(
        createConnectTransport({
          baseUrl: 'https://hatch.example.test/api/rpc',
          useBinaryFormat: true,
          fetch: async (input, init) =>
            handlePlatformApiRequest(new Request(input, init)),
        }),
      );
    }, 600_000);

    afterAll(async () => {
      await platform?.db.$client.end({ timeout: 1 });
      await admin?.unsafe(`drop database if exists "${database}" with (force)`);
      await admin?.end();
      await fs.rm(dataDir, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }, 30_000);

    it('serves the signed package to every credential, and its description alone', async () => {
      // An instance built without it says so.
      vi.stubEnv('HATCH_PLATFORM_UI_DIR', path.join(dataDir, 'missing'));
      fixture.credential = CREDENTIALS.session;
      expect(
        await failure(client.server.platformUi({ descriptionOnly: true })),
      ).toBe('PLATFORM_UI_UNAVAILABLE');

      vi.stubEnv('HATCH_PLATFORM_UI_DIR', builds.A);
      // No native App was deployed: the first request creates the keys.
      expect(await keys.readSigningKeys()).toBeNull();
      const files: string[] = [];
      for (const credential of ['session', 'api-key', 'run']) {
        fixture.credential = CREDENTIALS[credential];
        const {
          package: description,
          file,
          bytes,
        } = await download(`served-${credential}.nshpkg`);
        files.push(file);
        const state = (await keys.readSigningKeys())!;
        expect(description).toEqual({
          nshAppId: PLATFORM_UI_NSH_APP_ID,
          version: `0.1.0+hostapi.${description.hostApi.major}.${description.hostApi.minor}.aaaaaaaaaaaa`,
          build: 1,
          hostApi: { major: 1, minor: expect.any(Number) },
          commit: 'a'.repeat(40),
          commitTime: '2026-12-08T00:00:00Z',
          nshVersion: NSH_VERSION,
          sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
          size: bytes.length,
          keyId: state.activeReleaseKeyId,
          bytecode: true,
        });
        // The signed version names the same host contract.
        expect(readPlatformUiVersion(description.version)?.hostApi).toEqual(
          description.hostApi,
        );
        // The description alone, for a host comparing its cached copy.
        const alone = await client.server.platformUi({ descriptionOnly: true });
        expect(alone.bytes.length).toBe(0);
        expect(alone.package).toEqual(description);
      }
      // Every process serves the same bytes for a build and key.
      expect(
        new Set(await Promise.all(files.map((f) => fs.readFile(f, 'hex'))))
          .size,
      ).toBe(1);

      // A host trusting the instance's root (the App packages' trust)
      // accepts it: the platform UI's id, name, version and capabilities.
      const [result] = await verify('host-trust', files[0]!);
      expect(result).toMatchObject({
        ok: true,
        app: {
          id: PLATFORM_UI_NSH_APP_ID,
          name: 'Hatch',
          build: 1,
        },
      });
      // In `nsh publish`'s spelling (`webview` gains an empty `hosts`):
      // read as hosts read it, it grants exactly the platform UI's grant.
      expect([
        grantExcess(result!.capabilities, platformUiCapabilities()),
        grantExcess(platformUiCapabilities(), result!.capabilities),
      ]).toEqual([null, null]);

      fixture.credential = undefined;
      expect(
        await failure(client.server.platformUi({ descriptionOnly: true })),
      ).toBe('UNAUTHORIZED');
    }, 120_000);

    it('hashes a package file once for descriptions, and again once it changes', async () => {
      vi.stubEnv('HATCH_PLATFORM_UI_DIR', builds.A);
      const first = await served.platformUiPackage({ bytes: false });
      const dir = served.platformUiPackagesDir();
      const name = (await fs.readdir(dir)).find(
        (entry) =>
          entry.startsWith(`${first.build}-`) && entry.endsWith('.nshpkg'),
      );
      const file = path.join(dir, name!);
      const original = await fs.readFile(file);
      const open = vi.spyOn(fs, 'open');
      const opened = () => open.mock.calls.some(([target]) => target === file);
      try {
        // A description alone reads nothing it already hashed.
        const again = await served.platformUiPackage({ bytes: false });
        expect(again.sha256).toBe(first.sha256);
        expect(opened()).toBe(false);

        // The file was written again (packed anew): hashed again.
        const changed = Buffer.concat([original, Buffer.from([0])]);
        await fs.writeFile(file, changed);
        const rehashed = await served.platformUiPackage({ bytes: false });
        expect(opened()).toBe(true);
        expect(rehashed).toMatchObject({
          sha256: createHash('sha256').update(changed).digest('hex'),
          size: changed.length,
        });
      } finally {
        open.mockRestore();
        await fs.writeFile(file, original);
      }
      expect((await served.platformUiPackage({ bytes: false })).sha256).toBe(
        first.sha256,
      );
    }, 120_000);

    it('signs it with a rotated release key, and stops verifying a revoked one', async () => {
      fixture.credential = CREDENTIALS['api-key'];
      vi.stubEnv('HATCH_PLATFORM_UI_DIR', builds.A);
      const before = await download('before-rotation.nshpkg');
      const oldKey = before.package.keyId;

      // A plain rotation: the next request is signed with the new key at
      // the same build, which a host that accepted the old one takes, and
      // the old key's package keeps verifying.
      const rotation = await client.apps.nativePackage.rotateKey({
        revokePrevious: false,
      });
      const rotated = await download('rotated.nshpkg');
      expect(rotated.package).toMatchObject({
        build: before.package.build,
        keyId: rotation.keyId,
      });
      expect(rotated.package.sha256).not.toBe(before.package.sha256);
      expect(
        (await verify('rotation-trust', before.file, rotated.file)).map(
          (result) => [result.ok, result.keyId, result.app?.build],
        ),
      ).toEqual([
        [true, oldKey, before.package.build],
        [true, rotation.keyId, before.package.build],
      ]);
      expect(await fs.readdir(served.platformUiPackagesDir())).toEqual([
        `${rotated.package.build}-${(await readInputDigest(builds.A)).slice(0, 16)}-nsh${NSH_VERSION}-${rotation.keyId}.nshpkg`,
      ]);

      // A key that leaked: rotate and revoke it in one step. Its packages
      // are refused under the new revocation list; the new one verifies.
      const replaced = await client.apps.nativePackage.rotateKey({
        revokePrevious: true,
      });
      expect(replaced).toMatchObject({
        previousKeyId: rotation.keyId,
        previousRevoked: true,
      });
      const resigned = await download('resigned.nshpkg');
      expect(resigned.package.keyId).toBe(replaced.keyId);
      expect(
        (await verify('revocation-trust', rotated.file, resigned.file)).map(
          (result) => result.ok,
        ),
      ).toEqual([false, true]);
    }, 120_000);

    it('never serves an older build, also after the instance rolls back', async () => {
      fixture.credential = CREDENTIALS.run;
      const builds_: number[] = [];
      const files: string[] = [];
      for (const [step, dir] of [
        ['a', builds.A],
        ['b', builds.B],
        ['a-again', builds.A],
      ] as const) {
        vi.stubEnv('HATCH_PLATFORM_UI_DIR', dir);
        const { package: description, file } = await download(
          `rollback-${step}.nshpkg`,
        );
        builds_.push(description.build);
        files.push(file);
      }
      const first = builds_[0]!;
      expect(builds_).toEqual([first, first + 1, first + 2]);
      // A host accepts each in turn: the rolled-back UI is a newer build.
      expect(
        (await verify(`rollback-trust-${ulid()}`, ...files)).map((result) => [
          result.ok,
          result.app?.version.endsWith('.aaaaaaaaaaaa')
            ? 'A'
            : result.app?.version.endsWith('.bbbbbbbbbbbb')
              ? 'B'
              : '?',
        ]),
      ).toEqual([
        [true, 'A'],
        [true, 'B'],
        [true, 'A'],
      ]);
      // Only the build served now is kept.
      expect(await fs.readdir(served.platformUiPackagesDir())).toHaveLength(1);
    }, 120_000);

    it('never returns a build that another revision overtook while it was being signed', async () => {
      // A rolling upgrade: a request of the old revision (A) takes its
      // build, and while it signs, a request of the new revision (B) takes
      // the next one and serves it. A must not then return its older build,
      // which a host that accepted B's would refuse as a downgrade: it
      // fails, to be retried, and the retry takes a newer build.
      fixture.credential = CREDENTIALS['api-key'];
      // B is served now, so A's request takes a new build and signs it.
      vi.stubEnv('HATCH_PLATFORM_UI_DIR', builds.B);
      await served.platformUiPackage();
      vi.stubEnv('HATCH_PLATFORM_UI_DIR', builds.A);
      let entered!: () => void;
      const packing = new Promise<void>((resolve) => (entered = resolve));
      let release!: () => void;
      fixture.packGate = {
        entered,
        release: new Promise<void>((resolve) => (release = resolve)),
      };
      const old = failure(client.server.platformUi({ descriptionOnly: true }));
      await packing;

      vi.stubEnv('HATCH_PLATFORM_UI_DIR', builds.B);
      const next = await download('overtaking.nshpkg');
      release();
      expect(await old).toBe('PLATFORM_UI_CHANGED');

      vi.stubEnv('HATCH_PLATFORM_UI_DIR', builds.A);
      const retried = await download('retried.nshpkg');
      expect(retried.package.version).toMatch(/\.aaaaaaaaaaaa$/);
      expect(retried.package.build).toBe(next.package.build + 1);
      expect(
        (
          await verify(`overtaken-trust-${ulid()}`, next.file, retried.file)
        ).map((result) => result.ok),
      ).toEqual([true, true]);
    }, 120_000);

    it('serves nothing from a description or input that is not readable, or names another id', async () => {
      fixture.credential = CREDENTIALS['api-key'];
      for (const [name, text] of [
        ['truncated', '{"format": 1, "nshAppId": "dev.ha'],
        [
          'another-id',
          JSON.stringify({
            ...JSON.parse(
              await fs.readFile(
                path.join(builds.A, 'platform-ui.json'),
                'utf8',
              ),
            ),
            nshAppId: 'dev.hatch.app.notes',
          }),
        ],
      ] as const) {
        const dir = path.join(dataDir, `description-${name}`);
        await fs.cp(builds.A, dir, { recursive: true });
        await fs.writeFile(path.join(dir, 'platform-ui.json'), text);
        vi.stubEnv('HATCH_PLATFORM_UI_DIR', dir);
        expect(
          await failure(client.server.platformUi({ descriptionOnly: true })),
        ).toBe('PLATFORM_UI_UNAVAILABLE');
      }
      // A package input that cannot be packed: nothing a retry fixes. Its
      // digest is new, so the instance tries to sign it as another build.
      const dir = path.join(dataDir, 'input-truncated');
      await fs.cp(builds.A, dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, 'native-package', 'package-input.json'),
        '{"format": 1, "nshPack',
      );
      await fs.writeFile(
        path.join(dir, 'platform-ui.json'),
        JSON.stringify({
          ...JSON.parse(
            await fs.readFile(path.join(builds.A, 'platform-ui.json'), 'utf8'),
          ),
          inputDigest: 'f'.repeat(64),
        }),
      );
      vi.stubEnv('HATCH_PLATFORM_UI_DIR', dir);
      expect(
        await failure(client.server.platformUi({ descriptionOnly: true })),
      ).toBe('PLATFORM_UI_UNAVAILABLE');
    }, 120_000);

    it('signs only the input its description names, also when the build is redone while it packs', async () => {
      fixture.credential = CREDENTIALS['api-key'];
      const description = JSON.parse(
        await fs.readFile(path.join(builds.A, 'platform-ui.json'), 'utf8'),
      ) as Record<string, unknown>;
      const versionB = JSON.parse(
        await fs.readFile(path.join(builds.B, 'platform-ui.json'), 'utf8'),
      ).version as string;
      // An input that is not the one its description names stays so: a
      // retry changes nothing. Here the description names another input,
      // or another version than the input's.
      for (const [name, change] of [
        ['digest', { inputDigest: 'd'.repeat(64) }],
        ['version', { version: versionB, inputDigest: 'e'.repeat(64) }],
      ] as const) {
        const dir = path.join(dataDir, `described-${name}`);
        await fs.cp(builds.A, dir, { recursive: true });
        await fs.writeFile(
          path.join(dir, 'platform-ui.json'),
          JSON.stringify({ ...description, ...change }),
        );
        vi.stubEnv('HATCH_PLATFORM_UI_DIR', dir);
        expect(
          await failure(client.server.platformUi({ descriptionOnly: true })),
        ).toBe('PLATFORM_UI_UNAVAILABLE');
      }

      // `pnpm build:platform-ui` replaces the build directory, with another
      // input of the same version, while a request packs the one it
      // described: that request fails, to be retried, rather than sign the
      // new input under the old description. The first input differs from
      // A's in its description's layout alone.
      const dir = path.join(dataDir, 'rebuilt');
      await fs.cp(builds.A, dir, { recursive: true });
      const input = path.join(dir, 'native-package', 'package-input.json');
      const relaid = `${JSON.stringify(
        JSON.parse(await fs.readFile(input, 'utf8')),
        null,
        4,
      )}\n`;
      await fs.writeFile(input, relaid);
      await fs.writeFile(
        path.join(dir, 'platform-ui.json'),
        JSON.stringify({
          ...description,
          inputDigest: createHash('sha256').update(relaid).digest('hex'),
        }),
      );
      vi.stubEnv('HATCH_PLATFORM_UI_DIR', dir);
      let entered!: () => void;
      const packing = new Promise<void>((resolve) => (entered = resolve));
      let release!: () => void;
      fixture.packGate = {
        entered,
        release: new Promise<void>((resolve) => (release = resolve)),
      };
      const described = failure(
        client.server.platformUi({ descriptionOnly: true }),
      );
      await packing;
      await fs.rm(dir, { recursive: true });
      await fs.cp(builds.A, dir, { recursive: true });
      release();
      expect(await described).toBe('PLATFORM_UI_CHANGED');

      // The retry signs the input now there, as a build of its own.
      const retried = await download('rebuilt.nshpkg');
      expect(retried.package.version).toBe(description.version);
      const [verified] = await verify(`rebuilt-trust-${ulid()}`, retried.file);
      expect(verified).toMatchObject({
        ok: true,
        app: { build: retried.package.build },
      });
      const { getPlatformConfig } = await import('../platform-config');
      expect(await getPlatformConfig('platformUi.package')).toEqual({
        build: retried.package.build,
        inputDigest: await readInputDigest(builds.A),
      });
    }, 120_000);
  },
);

async function readInputDigest(dir: string): Promise<string> {
  const description = JSON.parse(
    await fs.readFile(path.join(dir, 'platform-ui.json'), 'utf8'),
  ) as { inputDigest: string };
  return description.inputDigest;
}
