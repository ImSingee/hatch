/**
 * What `pnpm build:platform-ui` writes beside the platform UI's package
 * input (`dist/platform-ui/platform-ui.json`), and the platform reads to
 * serve it. Pure, so the build script shares it.
 */
import { z } from 'zod';

export const PLATFORM_UI_DESCRIPTION_FILE = 'platform-ui.json';

export const platformUiDescriptionSchema = z.object({
  format: z.literal(1),
  nshAppId: z.string().min(1),
  /** `<product>+hostapi.<major>.<minor>.<commit>`, signed in the package. */
  version: z.string().min(1),
  hostApi: z.object({
    major: z.number().int().min(1),
    minor: z.number().int().min(0),
  }),
  /** The instance build's commit and its time, or null outside Git. */
  commit: z.string().nullable(),
  commitTime: z.string().nullable(),
  nshVersion: z.string().min(1),
  bytecode: z.boolean(),
  /** SHA-256 of the input's description, which hashes every file. */
  inputDigest: z.string().regex(/^[0-9a-f]{64}$/),
});

export type PlatformUiDescription = z.infer<typeof platformUiDescriptionSchema>;
