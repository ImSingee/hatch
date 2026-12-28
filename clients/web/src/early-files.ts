/**
 * What the page asks for before the UI runs. NSH learns of its files step by
 * step (its runtime names the next ones, the UI's code its screens), and on a
 * slow line each step waits for an answer. The build knows them all
 * (`scripts/build-platform-ui-web.ts`), so the page asks at once.
 *
 * A plain `fetch`, not `<link rel="modulepreload">` or `preload`: NSH runs the
 * UI in a frame of its own, which has other module scripts than the page but
 * the same HTTP cache, and WebKit downloads a preload still on its way twice.
 */
export type EarlyFiles = {
  /** Another one whenever one of the files is another. */
  build: string;
  /** Their addresses; the lists below name them by their place in this one. */
  files: string[];
  /** The engine and the UI's code: the first screen waits for these. */
  engine: number[];
  /** What every page loads after them. */
  every: number[];
  /** By screen: its own files, and the parts of the engine it uses. */
  screens: Record<string, number[]>;
};

/** Reads a copy of `response` to its end; `onBytes` whenever some come. */
async function follow(response: Response, onBytes: () => void): Promise<void> {
  const reader = response.body?.getReader();
  while (reader && !(await reader.read()).done) onBytes();
}

/** The screens whose files this browser has, and of which build. */
const LOADED = 'hatch.web.loaded';

function loadedScreens(build: string): string[] | null {
  try {
    const kept = JSON.parse(localStorage.getItem(LOADED) ?? 'null');
    return kept?.build === build && Array.isArray(kept.screens)
      ? kept.screens
      : null;
  } catch {
    return null;
  }
}

function keepLoaded(build: string, screens: string[]): void {
  try {
    localStorage.setItem(LOADED, JSON.stringify({ build, screens }));
  } catch {
    // Without storage every visit asks early.
  }
}

/**
 * Asks for the files of a page that shows `screens` first. The parts of the
 * engine a screen uses can be half as large as the engine, and nothing shows
 * before that is there: they wait for it. Files that came on an earlier visit
 * are left to NSH, as asking for them only takes a slow device's time.
 *
 * Returns the answers NSH takes itself, by address, as from its own first
 * script: those of the engine and its parts. The rest its frame finds in the
 * browser's cache.
 */
export function loadEarly(
  { build, files, engine, every, screens: byScreen }: EarlyFiles,
  screens: string[],
  onBytes: () => void,
): {
  answers: Map<string, Promise<Response>>;
  pending: () => boolean;
  /** Asks for the files left to NSH too, as the browser may have dropped
   * them; `false` when there are none, or no more. */
  askForRest: () => boolean;
} {
  const answers = new Map<string, Promise<Response>>();
  const isWasm = (index: number) => files[index].endsWith('.wasm');
  let onTheirWay = 0;
  /** `true` once the whole file is there. */
  const load = async (
    index: number,
    taken = isWasm(index),
  ): Promise<boolean> => {
    const url = new URL(files[index], document.baseURI).href;
    onTheirWay += 1;
    try {
      // The small ones must not take the line from the engine.
      const priority = engine.includes(index) ? 'auto' : 'low';
      const answer = fetch(url, { priority });
      if (taken) answers.set(url, answer);
      const response = await answer;
      if (!response.ok) throw new Error(String(response.status));
      await follow(taken ? response.clone() : response, onBytes);
      return true;
    } catch {
      // NSH asks for a part again when it needs it, and reports the engine.
      if (!engine.includes(index)) answers.delete(url);
      return false;
    } finally {
      onTheirWay -= 1;
    }
  };

  const loaded = loadedScreens(build);
  const missing = screens.filter((name) => !loaded?.includes(name));
  const wanted = [
    ...new Set([
      ...(loaded ? [] : every),
      ...missing.flatMap((name) => byScreen[name] ?? []),
    ]),
  ];
  const engineLoads = engine.map((index) => load(index));
  const small = wanted
    .filter((index) => !isWasm(index))
    .map((index) => load(index));
  void Promise.all(engineLoads).then(async (came) => {
    const parts = wanted.filter(isWasm).map((index) => load(index));
    const all = [...came, ...(await Promise.all([...small, ...parts]))];
    if (missing.length && all.every(Boolean))
      keepLoaded(build, [...(loaded ?? []), ...missing]);
  });
  const rest = loaded
    ? new Set([...every, ...screens.flatMap((name) => byScreen[name] ?? [])])
    : new Set<number>();
  return {
    answers,
    pending: () => onTheirWay > 0,
    askForRest: () => {
      const left = [...rest].filter((index) => !wanted.includes(index));
      rest.clear();
      // NSH has asked for the parts itself by now, so none is kept for it.
      for (const index of left) void load(index, false);
      return left.length > 0;
    },
  };
}
