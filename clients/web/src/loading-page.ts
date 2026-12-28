/**
 * What the page shows until the UI does: the logo, after a while that it is
 * still loading, and, when something is wrong, what, with the ways on. A slow
 * line that still delivers is not wrong. The page's own markup and styles
 * draw it (`loadingMarkup`, `page.css`), so it needs none of the files it
 * waits for.
 */

/** NSH's own part of the page: hidden once the UI runs, `failed` when it says
 * that it does not, with the error in a `pre`. */
const STATUS = 'status';
/** What it says when all files came and the UI's own code failed; the build
 * checks that it still does. */
const NOT_STARTED = /could not start/i;
const LOADING = 'loading';
const FILES = '/api/platform-ui/';

export type LoadingState =
  /** The logo alone. */
  | 'start'
  /** It takes a while. */
  | 'slow'
  /** Files are on their way, and nothing of them has come for a while. */
  | 'stalled'
  /** A file did not load, or its code failed while it did: NSH says the same
   * of both. */
  | 'failed'
  /** Every file is there, and the UI does not start. */
  | 'stuck';

type Words = { en: string; 'zh-CN': string };

const both = (words: Words) =>
  `<span lang="en">${words.en}</span><span lang="zh-CN">${words['zh-CN']}</span>`;

/** WebKit draws nothing of a page that is still loading before it holds some
 * 200 characters, which this one does not: the logo came seconds late. */
const ENOUGH_TO_DRAW = `<div class="enough" aria-hidden="true">${'.'.repeat(240)}</div>`;

export function loadingMarkup(
  words: Record<
    'slow' | 'stalled' | 'failed' | 'stuck' | 'again' | 'classic',
    Words
  >,
): string {
  const line = (state: LoadingState & keyof typeof words) =>
    `<p data-when="${state}">${both(words[state])}</p>`;
  return `<div id="${LOADING}">
<img src="/logo192.png?v=20260828" alt="" width="44" height="44" fetchpriority="high">
<div class="dots" aria-hidden="true"><i></i><i></i><i></i></div>
<div role="status">${line('slow')}${line('stalled')}${line('failed')}${line('stuck')}</div>
<div class="ways"><button type="button" id="again">${both(words.again)}</button><a id="classic" href="?web-ui=react">${both(words.classic)}</a></div>
<pre></pre>
${ENOUGH_TO_DRAW}
</div>`;
}

export type LoadingTimes = {
  slowMs: number;
  /** No byte of a file that is still on its way. */
  stalledMs: number;
  /** Every file there, and no UI: a slow phone takes seconds to start it. */
  stuckMs: number;
  tickMs: number;
};

const TIMES: LoadingTimes = {
  slowMs: 4_000,
  stalledMs: 10_000,
  stuckMs: 20_000,
  tickMs: 500,
};

/**
 * Follows the start from the page's first script on. `pending`: whether files
 * the page knows of are still on their way; `came`: how many came, those that
 * others asked for too. Time counts in steps, not by the clock: while the
 * machine sleeps or the engine keeps the page busy, nothing can arrive.
 */
export function watchLoading(
  {
    pending,
    came,
    askForRest,
  }: {
    pending: () => boolean;
    came: () => number;
    /** Makes `pending` know of every file; `false` when it did. Not at once:
     * WebKit loads a file twice that is asked for while it is on its way. */
    askForRest: () => boolean;
  },
  times: LoadingTimes = TIMES,
): { arrived: () => void; stop: () => void } {
  const page = document.documentElement;
  let waited = 0;
  let quiet = 0;
  let known = 0;
  /** A script of the page itself did not load. */
  let broken = '';
  let status: HTMLElement | null = null;

  const state = (): LoadingState => {
    if (broken) return 'failed';
    if (status?.classList.contains('failed'))
      return NOT_STARTED.test(status.textContent) ? 'stuck' : 'failed';
    if (quiet >= times.stalledMs && pending()) return 'stalled';
    if (quiet >= times.stuckMs) return 'stuck';
    return waited >= times.slowMs ? 'slow' : 'start';
  };
  const show = () => {
    if (status?.hidden) {
      clearInterval(timer);
      delete page.dataset.loading;
      return;
    }
    const now = state();
    if (page.dataset.loading === now) return;
    page.dataset.loading = now;
    const detail = document.querySelector(`#${LOADING} pre`);
    if (detail)
      detail.textContent = status?.querySelector('pre')?.textContent || broken;
  };
  // It fails after its start too, so this goes on.
  const observer = new MutationObserver(show);
  const timer = setInterval(() => {
    waited += times.tickMs;
    const now = came();
    quiet = now === known ? quiet + times.tickMs : 0;
    known = now;
    if (quiet >= times.stalledMs && !pending() && askForRest()) quiet = 0;
    if (!status) {
      status = document.getElementById(STATUS);
      if (status)
        observer.observe(status, {
          attributeFilter: ['class', 'hidden'],
          childList: true,
        });
    }
    show();
  }, times.tickMs);
  const onError = ({ target }: Event) => {
    if (!(target instanceof HTMLScriptElement) || status?.hidden) return;
    // A browser's extensions add scripts of their own.
    if (!target.src.startsWith(new URL(FILES, location.origin).href)) return;
    broken = target.src;
    show();
  };
  const onClick = ({ target }: Event) => {
    if (target instanceof Element && target.closest('#again'))
      location.reload();
  };
  window.addEventListener('error', onError, true);
  document.addEventListener('click', onClick);
  show();
  return {
    arrived: () => {
      quiet = 0;
    },
    stop: () => {
      clearInterval(timer);
      observer.disconnect();
      window.removeEventListener('error', onError, true);
      document.removeEventListener('click', onClick);
      delete page.dataset.loading;
    },
  };
}
