/** Server-only: what `pnpm build:platform-ui` left for the instance. */
import path from 'node:path';
import { REPO_ROOT } from '~agent/paths';

/**
 * Where the instance's build put the package input: `dist/platform-ui`, or
 * `HATCH_PLATFORM_UI_DIR` for a platform run from elsewhere.
 */
export function platformUiBuildDir(): string {
  const configured = process.env.HATCH_PLATFORM_UI_DIR?.trim();
  return configured
    ? path.resolve(REPO_ROOT, configured)
    : path.join(REPO_ROOT, 'dist', 'platform-ui');
}

/** The same UI for browsers (`scripts/build-platform-ui-web.ts`): its page
 * and, under `files/`, everything the page loads. */
export function platformUiWebDir(): string {
  return path.join(platformUiBuildDir(), 'web');
}
