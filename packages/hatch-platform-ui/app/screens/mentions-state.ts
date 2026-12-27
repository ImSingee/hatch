/**
 * The Apps a message can mention, for the composers' `@`: read when a list
 * first opens and again each time one does, so an App made meanwhile is
 * there. All the instance lists, as on the Web.
 */
import { signal } from 'nsh';
import type { AppSummary } from '../core/apps';
import type { Instance } from '../core/instance';
import type { AppMention } from '../core/mentions';
import { sharedWhileRunning } from '../core/promises';
import { createIcons } from './icons';

export function createMentionApps(instance: Instance) {
  /** As last read; `null` before the first read answers. */
  const apps = signal<AppSummary[] | null>(null);
  const failed = signal(false);
  const reader = createIcons(instance);
  /** The slug of every App listed so far: a draft may mention one that has
   * left the list since. */
  const slugs = new Map<string, string>();
  const load = sharedWhileRunning(async () => {
    try {
      const list = await instance.listApps();
      for (const app of list) slugs.set(app.id, app.slug);
      apps.set(list);
      failed.set(false);
      reader.read(list);
    } catch {
      // What was read before still serves.
      failed.set(true);
    }
  });
  return {
    apps,
    icons: reader.icons,
    /** What the list says when it has no Apps to show. */
    state: (): 'ready' | 'loading' | 'failed' =>
      apps() !== null ? 'ready' : failed() ? 'failed' : 'loading',
    load,
    /** Picked mentions with what the instance keeps of their Apps. Those of
     * a message already `written` keep what it was kept with. */
    withSlugs: (
      mentions: readonly Omit<AppMention, 'slug'>[],
      written: readonly AppMention[] = [],
    ): AppMention[] =>
      mentions.flatMap(({ id, name, start }) => {
        const slug =
          written.find((mention) => mention.id === id)?.slug ?? slugs.get(id);
        return slug === undefined ? [] : [{ id, name, start, slug }];
      }),
    dispose: reader.dispose,
  };
}

export type MentionApps = ReturnType<typeof createMentionApps>;
