/**
 * Who the platform UI package is, for the built-in copy the hosts embed and
 * for the package each instance serves (`docs/platform-ui-host.md`, "The
 * instance's package"): its NSH app id and the version string that carries
 * the host contract it was built for.
 *
 * Pure: no `nsh` or Node import, so the server, the build and tests share it.
 */
import {
  HOST_CONTRACT_MAJOR,
  HOST_CONTRACT_MINOR,
} from '../app/host/contract.ts';

/**
 * The NSH app id of both copies: the built-in one and the one each instance
 * serves. A host keeps the UI's storage per instance origin, not by this id
 * (`docs/platform-ui-host.md`, "One instance per engine"). It is under
 * `dev.hatch.app.*`, which the instance's release key is certified for, so
 * the instance signs it with the key that signs App packages. No App can
 * have it: `nshAppId` writes an App's id with letters and digits only, and
 * this one has a `-`.
 */
export const PLATFORM_UI_NSH_APP_ID = 'dev.hatch.app.platform-ui';

/** The package's name (`nsh.json` `name`). */
export const PLATFORM_UI_NAME = 'Hatch';

/** A host contract version: the UI runs on a host that serves `major`; a
 * minor only adds optional calls, which the UI checks before it uses them. */
export type HostApiVersion = { major: number; minor: number };

/** The contract this source is built for. */
export const PLATFORM_UI_HOST_API: HostApiVersion = {
  major: HOST_CONTRACT_MAJOR,
  minor: HOST_CONTRACT_MINOR,
};

// ASCII classes, as the Swift and Kotlin cores read it.
const PRODUCT = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;
const COMMIT = /^[0-9a-f]{12}$/;
/** Build metadata a release version may carry (`1.2.3+build.7`). */
const BUILD_METADATA = /\+[0-9A-Za-z.-]+$/;

/**
 * The package's version: `<product>+hostapi.<major>.<minor>.<commit>`, with
 * the first 12 digits of the commit it was built from or `dev`. The package
 * header signs it, so a host reads the contract from a verified package
 * before it starts it. A release version's own build metadata
 * (`1.2.3+build.7`, which `pnpm release:set-version` accepts) is dropped:
 * semver has one `+`, and this one carries the host contract.
 */
export function platformUiVersion(
  product: string,
  commit: string | null,
  hostApi: HostApiVersion = PLATFORM_UI_HOST_API,
): string {
  const release = product.replace(BUILD_METADATA, '');
  if (!PRODUCT.test(release))
    throw new Error(`${product} is not a release version such as 1.2.0.`);
  const short = commit ? commit.slice(0, 12) : 'dev';
  if (short !== 'dev' && !COMMIT.test(short))
    throw new Error(`${commit} is not a commit SHA.`);
  return `${release}+hostapi.${hostApi.major}.${hostApi.minor}.${short}`;
}

/** Reads a version `platformUiVersion` wrote; `null` for any other. */
export function readPlatformUiVersion(version: string): {
  product: string;
  hostApi: HostApiVersion;
  commit: string | null;
} | null {
  const match =
    /^([^+]+)\+hostapi\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.([0-9a-f]{12}|dev)$/.exec(
      version,
    );
  if (!match || !PRODUCT.test(match[1]!)) return null;
  return {
    product: match[1]!,
    hostApi: { major: Number(match[2]), minor: Number(match[3]) },
    commit: match[4] === 'dev' ? null : match[4]!,
  };
}
