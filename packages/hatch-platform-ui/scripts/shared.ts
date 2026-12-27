/**
 * The modules the platform UI shares with the Web and the
 * Mobile app, copied from `packages/hatch-platform-api`: the timeline's
 * rows, the version list, the content catalog's helpers (`cardHead`,
 * `answeredCardHead`, `notificationHeadline`), the reply form's answers and
 * the card markup a detail shows, the `hatch:` link grammar, the rules of a
 * dashboard's layout, what a login session's `User-Agent` names and what a
 * chat model's blank limits come to. The UI ships only `app/`, so the files are
 * copied rather than imported, as `@hatch/ui` copies the compiler; the
 * sync test (`test/shared.test.ts`) fails when one was not copied again.
 *
 *   pnpm platform-ui:generate
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  copiedModule,
  formatAs,
} from '../../../sdk-internal/ui/scripts/outputs.ts';
import type { GeneratedFile } from '../../../sdk-internal/ui/scripts/outputs.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Each source module of `packages/hatch-platform-api`, by its copy's name
 * in `app/core/shared`. */
export const SHARED_FILES: Readonly<Record<string, string>> = {
  'dashboard-layout': 'dashboard-layout.gen',
  'deep-link': 'deep-link.gen',
  'model-limits': 'model-limits.gen',
  'notification-content': 'content.gen',
  'notification-content-text': 'text.gen',
  'notification-reply': 'reply.gen',
  'notification-timeline': 'timeline.gen',
  'notification-versions': 'versions.gen',
  'user-agent': 'user-agent.gen',
};

export function sharedFiles(): GeneratedFile[] {
  return Object.entries(SHARED_FILES).map(([source, target]) => {
    const file = path.join(ROOT, 'app/core/shared', `${target}.ts`);
    return {
      path: file,
      content: formatAs(
        file,
        copiedModule(
          source,
          SHARED_FILES,
          'packages/hatch-platform-ui/scripts/shared.ts',
        ),
      ),
    };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const file of sharedFiles()) {
    fs.mkdirSync(path.dirname(file.path), { recursive: true });
    fs.writeFileSync(file.path, file.content);
    console.log(`wrote ${path.relative(process.cwd(), file.path)}`);
  }
}
