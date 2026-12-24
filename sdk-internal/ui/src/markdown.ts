/** Lists and quotes in each other past this read as they are written. NSH's
 * reader (`TextView`) takes 20 ms for so many, but about the cube of their
 * number: 0.8 seconds for 500 on a Mac, while nothing else is drawn, and for
 * 1000 the engine stops the call at its limit of 2. */
const MAX_NESTING = 100;

const SPACE = 32;
const TAB = 9;
const LINE_END = 10;
const QUOTE = 62;

const isDigit = (code: number) => code >= 48 && code <= 57;
const isBlank = (code: number) => code === SPACE || code === TAB;

/** The end of the list marker (`-`, `*`, `+`, `1.`, `1)`) at `at`, or `at`
 * where there is none. */
function afterListMarker(source: string, at: number): number {
  let end = at;
  while (end - at < 9 && isDigit(source.charCodeAt(end))) end++;
  const marks = end > at ? '.)' : '-*+';
  if (end >= source.length || !marks.includes(source[end]!)) return at;
  const next = source.charCodeAt(++end);
  return end === source.length || isBlank(next) || next === LINE_END ? end : at;
}

/** Whether a line opens more than `MAX_NESTING` lists and quotes: by its
 * markers, and by the indentation before one, two columns or more for each
 * list it is in. One pass over the start of each line. */
function nestsTooDeep(source: string): boolean {
  let at = 0;
  while (at < source.length) {
    let markers = 0;
    let columns = 0;
    for (;;) {
      const code = source.charCodeAt(at);
      if (isBlank(code)) {
        columns += code === TAB ? 4 : 1;
        at++;
        continue;
      }
      const end = code === QUOTE ? at + 1 : afterListMarker(source, at);
      if (end === at) break;
      markers++;
      // The space after each marker is its own, not indentation.
      const indent = Math.max(0, columns - (markers - 1));
      if (markers + indent / 2 > MAX_NESTING) return true;
      at = end;
    }
    const next = source.indexOf('\n', at);
    if (next === -1) return false;
    at = next + 1;
  }
  return false;
}

/** Markdown that NSH's reader reads in reasonable time: `source`, or all of
 * it as one code block where its lists and quotes are nested past reading. */
export function readableMarkdown(source: string): string {
  if (!nestsTooDeep(source)) return source;
  const runs = source.match(/~{3,}/g) ?? [];
  const longest = runs.reduce((most, run) => Math.max(most, run.length), 2);
  const fence = '~'.repeat(longest + 1);
  return `${fence}\n${source}\n${fence}`;
}
