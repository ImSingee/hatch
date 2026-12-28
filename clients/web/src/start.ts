/** The start of the page: its files, and what shows until the UI does. */
import { loadEarly, type EarlyFiles } from './early-files';
import { watchLoading, type LoadingTimes } from './loading-page';

/** Whether a file the page loads by a tag of its own is still on its way:
 * NSH's start script and its runtime. */
const tagsPending = () =>
  [
    ...document.querySelectorAll<HTMLLinkElement | HTMLScriptElement>(
      'link[rel="modulepreload"][href^="/api/platform-ui/"], script[src^="/api/platform-ui/"]',
    ),
  ].some(
    (tag) =>
      performance.getEntriesByName('href' in tag ? tag.href : tag.src)
        .length === 0,
  );

/** The files that came to the page and to the frame NSH runs the UI in, which
 * loads the UI's code itself and has a list of its own. */
const filesCame = () =>
  [window, ...Array.from({ length: frames.length }, (_, i) => frames[i])]
    .map((view) => {
      try {
        return view.performance.getEntriesByType('resource').length;
      } catch {
        // Of another site: none of NSH's.
        return 0;
      }
    })
    .reduce((sum, count) => sum + count, 0);

export function start(
  files: EarlyFiles,
  screens: string[],
  times?: LoadingTimes,
): () => void {
  const { arrived, stop } = watchLoading(
    { pending: () => early.pending() || tagsPending(), came: filesCame },
    times,
  );
  const early = loadEarly(files, screens, arrived);
  // The name NSH's start script looks for: it takes these answers.
  Object.assign(window, { fetches: early.answers });
  return stop;
}
