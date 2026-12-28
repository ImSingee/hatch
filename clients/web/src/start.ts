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

export function start(
  files: EarlyFiles,
  screens: string[],
  times?: LoadingTimes,
): () => void {
  const { arrived, stop } = watchLoading(
    () => early.pending() || tagsPending(),
    times,
  );
  const early = loadEarly(files, screens, arrived);
  // Those of others too: of NSH's scripts, and of the UI once it runs.
  const observer = new PerformanceObserver(arrived);
  observer.observe({ type: 'resource' });
  // The name NSH's start script looks for: it takes these answers.
  Object.assign(window, { fetches: early.answers });
  return () => {
    observer.disconnect();
    stop();
  };
}
