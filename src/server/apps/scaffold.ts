/** Server-only: scaffold a new app source tree from the template. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ulid } from 'ulid';
import { TEMPLATES_DIR } from '~agent/paths';
import { isAppManagedPathSegment } from '~/app-managed-path';
import {
  APP_NAME_MAX_LENGTH,
  APP_SLUG_MAX_LENGTH,
  isAppNameWithinMaxLength,
} from '~/app-identity';
import { db, schema } from '~/db';
import { AppError } from '~server/errors';
import { lockUserPins, nextSidebarSortOrder, pinsChanged } from '~server/pins';
import { appSlugExists, claimAppSlug } from './access';
import { ensureAppRepo } from './git';
import { isValidAppSlug } from './manifest';

/** A rendered template file: a safe relative path and base64 contents. */
type ScaffoldFile = { path: string; contentBase64: string };

/** Substitute original tokens once; never reinterpret user-provided text. */
function applyReplacements(
  text: string,
  replacements: Record<string, string>,
): string {
  const tokens = Object.keys(replacements).map((token) =>
    token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  );
  if (!tokens.length) return text;
  return text.replace(
    new RegExp(tokens.join('|'), 'g'),
    (token) => replacements[token],
  );
}

/** Render authored files without executing any template source. */
export async function renderTemplate(
  templateDir: string,
  substitutions: Record<string, Record<string, string>>,
  opts: { exclude?: string[] } = {},
): Promise<ScaffoldFile[]> {
  const files: ScaffoldFile[] = [];
  const excluded = new Set(opts.exclude ?? []);
  const excludesManagedDirectory = [...excluded].some((candidate) =>
    candidate.split('/').some(isAppManagedPathSegment),
  );

  async function walk(dir: string, prefix: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (
        excluded.has(rel) ||
        (excludesManagedDirectory && isAppManagedPathSegment(entry.name))
      ) {
        continue;
      }
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      const subs = substitutions[rel];
      const content = subs
        ? Buffer.from(
            applyReplacements(await fs.readFile(abs, 'utf8'), subs),
            'utf8',
          )
        : await fs.readFile(abs);
      files.push({ path: rel, contentBase64: content.toString('base64') });
    }
  }

  await walk(templateDir, '');
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

export type CreateAppInput = {
  /**
   * Mutable, human-facing URL slug (kebab-case). The immutable internal `id`
   * is generated here (a ULID) and is independent of the slug.
   */
  slug: string;
  name: string;
  description?: string;
  /**
   * Whether to pin the new app to its creator's navigation. Defaults to true.
   * Pinning is a navigation preference, independent of the capabilities that
   * become active only after a successful deployment.
   */
  pin?: boolean;
};

type CreateAppResult = {
  id: string;
  slug: string;
  name: string;
  /** Rendered template for the caller to write into its own worktree. */
  files: ScaffoldFile[];
};

export type CreateAppContext = {
  /** Conversation that requested this App; omitted by non-Agent callers. */
  sessionId?: string;
  /**
   * The user the App is pinned for. Pins are personal, so without one (a Run
   * no user prompted) the App is created unpinned.
   */
  creatorId?: string;
};

/**
 * Register a new app: validate the slug, mint the immutable id, create the
 * canonical bare repo and the database row, and render the scaffold template.
 * The rendered files are RETURNED, not written — the caller (the `hatch`
 * CLI) writes them into its own checkout and commits from there.
 */
export async function createApp(
  input: CreateAppInput,
  context: CreateAppContext = {},
): Promise<CreateAppResult> {
  const slug = input.slug.trim();
  if (slug.length > APP_SLUG_MAX_LENGTH) {
    throw new Error(`slug must be at most ${APP_SLUG_MAX_LENGTH} characters.`);
  }
  if (!isValidAppSlug(slug)) {
    throw new Error(
      'slug must be kebab-case (lowercase letters, digits, and hyphens, ' +
        'starting with a letter or digit).',
    );
  }

  const name = input.name.trim() || slug;
  if (!isAppNameWithinMaxLength(name)) {
    throw new Error(`name must be at most ${APP_NAME_MAX_LENGTH} characters.`);
  }

  if (await appSlugExists(slug)) {
    throw new Error(`Slug "${slug}" is already in use.`);
  }

  if (context.sessionId) {
    const session = await db.query.agentSessions.findFirst({
      where: { id: context.sessionId },
      columns: { id: true },
    });
    if (!session) throw new AppError('Agent session not found.', 404);
  }

  // The id is an immutable internal key, independent of the mutable slug.
  const id = ulid().toLowerCase();
  const repoPath = await ensureAppRepo(id);

  const description = (input.description ?? '').trim();

  const files = await renderTemplate(
    path.join(TEMPLATES_DIR, 'default-app'),
    {
      'manifest.ts': {
        __APP_ID__: JSON.stringify(id),
        __APP_NAME__: JSON.stringify(name),
        __APP_DESCRIPTION__: JSON.stringify(description),
      },
      // package.json `name` is never published; the kebab-case slug is a
      // valid, readable npm name, so a plain substitution is safe.
      'package.json': { __APP_ID__: slug },
      // A JSON string is a TS string literal: the name renders as written.
      'app/main.tsx': { __APP_NAME__: JSON.stringify(name) },
    },
    // Generated dependencies, stubs, and platform-owned SDK files are prepared
    // in the Agent worktree. Never let stale template artifacts enter source.
    { exclude: ['.hatch', 'gen', 'node_modules'] },
  );

  let pinned = false;
  await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(schema.apps)
      .values({
        id,
        slug,
        name,
        description: description || null,
        status: 'draft',
        repoPath,
      })
      .returning({ id: schema.apps.id });
    if (!created) throw new Error('Failed to create app.');
    await claimAppSlug(tx, slug);

    if (context.sessionId) {
      await tx.insert(schema.agentSessionApps).values({
        sessionId: context.sessionId,
        appId: id,
      });
    }

    // Pinning is independent of deploy-time capabilities. A draft has none
    // yet; deploy_app declares them from the source manifest after the build
    // succeeds. Mirrors the insert in `pinApp`.
    if ((input.pin ?? true) && context.creatorId) {
      await lockUserPins(tx, context.creatorId);
      await tx.insert(schema.sidebarItems).values({
        userId: context.creatorId,
        appId: id,
        label: name,
        sortOrder: nextSidebarSortOrder(context.creatorId),
      });
      pinned = true;
    }
  });
  if (pinned && context.creatorId) pinsChanged(context.creatorId);

  return {
    id,
    slug,
    name,
    files,
  };
}
