/**
 * What a step of a reply shows when it is opened: a call's inputs, its
 * request, and its output or the change it made to a file. Read from the
 * stored call and its result, or from the live stream, both of which hold
 * whatever the model and the tool wrote.
 * Ported from the Web UI (`src/components/agent/types.ts` and `steps.tsx`);
 * `test/steps.test.ts` keeps the two equal, above all in what they hide.
 */
import type { JsonValue } from './types';
import { record } from './types';

/** A call's result. `text` is null when there is none to show. */
export type ToolResult = {
  text: string | null;
  isError: boolean;
  details?: JsonValue;
};

/** An input shown under a name of its own, above the whole request. */
export type InputField =
  | 'filePath'
  | 'fileContents'
  | 'questions'
  | 'command'
  | 'query'
  | 'maxResults'
  | 'searchDepth'
  | 'topic'
  | 'timeRange'
  | 'includeDomains'
  | 'excludeDomains'
  | 'url'
  | 'extractDepth';
export type StepInput = { field: InputField; value: string };

/** What a call worked on, beside its name; `cut` is the end that gives way
 * when it does not fit. */
export type StepTarget = { value: string; cut: 'start' | 'end' };

export type StepOutput =
  | { kind: 'diff'; diff: string }
  | {
      kind: 'text';
      /** What the text is, which names it and says what an empty one means. */
      of: 'output' | 'error' | 'file' | 'directory';
      text: string;
      /** Where a file was read from, when not from its start. */
      offset: number;
    }
  /** A question that was given up. */
  | { kind: 'canceled'; byUser: boolean };

type Args = Record<string, JsonValue>;

function argsOf(value: JsonValue | undefined): Args | undefined {
  return record(value) ? value : undefined;
}

function listedPath(value: JsonValue | undefined): string | undefined {
  const args = argsOf(value);
  if (!args) return undefined;
  if (!Object.hasOwn(args, 'path')) return '.';
  if (typeof args.path !== 'string') return undefined;
  return args.path || '.';
}

const FILE_TOOLS = ['list_files', 'read_file', 'write_file', 'edit_file'];

/** The path a file tool resolved, as its result says. */
function resolvedPath(
  details: JsonValue | undefined,
): { relativePath: string; absolutePath: string } | undefined {
  return record(details) &&
    typeof details.relativePath === 'string' &&
    details.relativePath &&
    typeof details.absolutePath === 'string' &&
    details.absolutePath
    ? {
        relativePath: details.relativePath,
        absolutePath: details.absolutePath,
      }
    : undefined;
}

/** The path in a result from before results held both paths. */
function olderPath(
  name: string,
  result: ToolResult | null,
): string | undefined {
  const path =
    result && !result.isError ? argsOf(result.details)?.path : undefined;
  if (typeof path !== 'string') return undefined;
  return path || (name === 'list_files' ? '.' : undefined);
}

function reportedApps(args: Args): string {
  return Array.isArray(args.app_ids)
    ? args.app_ids
        .flatMap((id) =>
          typeof id === 'string' && id.trim() ? [id.trim()] : [],
        )
        .join(', ')
    : '';
}

/** The argument that tells calls of a tool apart: a path, a command. */
export function argumentTarget(
  name: string,
  value: JsonValue | undefined,
): StepTarget | undefined {
  if (name === 'list_files') {
    const path = listedPath(value);
    return path === undefined ? undefined : { value: path, cut: 'start' };
  }
  const args = argsOf(value);
  if (!args) return undefined;
  if (name === 'report_deployed_apps') {
    const ids = reportedApps(args);
    return ids ? { value: ids, cut: 'end' } : undefined;
  }
  const pick = (
    key: string,
    cut: StepTarget['cut'] = 'end',
  ): StepTarget | undefined => {
    const text = args[key];
    return typeof text === 'string' ? { value: text, cut } : undefined;
  };
  const first = Array.isArray(args.queries) ? args.queries[0] : undefined;
  const raw =
    name === 'run_command'
      ? pick('command')
      : name === 'web_search'
        ? (pick('query') ??
          (typeof first === 'string'
            ? { value: first, cut: 'end' as const }
            : undefined))
        : name === 'web_fetch'
          ? pick('url')
          : (pick('id') ?? pick('path', 'start') ?? pick('name'));
  const line = raw?.value.replace(/\s+/g, ' ').trim();
  if (!raw || !line) return undefined;
  return {
    value:
      raw.cut === 'end' && line.length > 48 ? `${line.slice(0, 48)}…` : line,
    cut: raw.cut,
  };
}

/** What a call worked on: the file its result names, else its argument. */
export function stepTarget(
  name: string,
  args: JsonValue | undefined,
  result: ToolResult | null,
): StepTarget | undefined {
  const resolved = FILE_TOOLS.includes(name)
    ? resolvedPath(result?.details)
    : undefined;
  if (resolved) {
    // A path that climbs two levels reads worse than the absolute one.
    const [one, two] = resolved.relativePath.split('/');
    return {
      value:
        one === '..' && two === '..'
          ? resolved.absolutePath
          : resolved.relativePath,
      cut: 'start',
    };
  }
  const older = olderPath(name, result);
  return older === undefined
    ? argumentTarget(name, args)
    : { value: older, cut: 'start' };
}

/** The whole request as indented JSON; undefined when there is none. The
 * value of an App's key-value entry is hidden unless the request says it is
 * no secret: without the flag the entry keeps the one it had. */
export function requestJson(
  name: string,
  value: JsonValue | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  const args = argsOf(value);
  const hidden =
    name === 'query_app_kv' &&
    args?.action === 'set' &&
    args.secret !== false &&
    Object.hasOwn(args, 'value');
  return JSON.stringify(
    hidden ? { ...args, value: '[REDACTED]' } : value,
    null,
    2,
  );
}

const SEARCH_INPUTS: [InputField, string][] = [
  ['query', 'query'],
  ['maxResults', 'max_results'],
  ['searchDepth', 'search_depth'],
  ['topic', 'topic'],
  ['timeRange', 'time_range'],
  ['includeDomains', 'include_domains'],
  ['excludeDomains', 'exclude_domains'],
];
const FETCH_INPUTS: [InputField, string][] = [
  ['url', 'url'],
  ['query', 'query'],
  ['extractDepth', 'extract_depth'],
];

function plainInputs(args: Args, fields: [InputField, string][]): StepInput[] {
  return fields.flatMap(([field, key]): StepInput[] => {
    const value = args[key];
    if (typeof value === 'string') return [{ field, value }];
    if (typeof value === 'number') return [{ field, value: String(value) }];
    return Array.isArray(value) &&
      value.every((item) => typeof item === 'string')
      ? [{ field, value: JSON.stringify(value) }]
      : [];
  });
}

/** The questions of an `ask`, numbered, with their choices. */
function questionList(value: JsonValue[], selectMultiple: string): string {
  return value
    .flatMap((item, index) => {
      if (!record(item) || typeof item.prompt !== 'string') return [];
      const options = Array.isArray(item.options)
        ? item.options.flatMap((option) =>
            record(option) && typeof option.label === 'string'
              ? [`- ${option.label}`]
              : [],
          )
        : [];
      return [
        [
          `${index + 1}. ${item.prompt}`,
          ...(item.allowMultiple === true ? [selectMultiple] : []),
          ...options,
        ].join('\n'),
      ];
    })
    .join('\n\n');
}

/** The arguments worth reading on their own. */
export function argumentInputs(
  name: string,
  value: JsonValue | undefined,
  selectMultiple: string,
): StepInput[] {
  if (name === 'list_files') {
    const path = listedPath(value);
    return path === undefined ? [] : [{ field: 'filePath', value: path }];
  }
  const args = argsOf(value);
  if (!args) return [];
  switch (name) {
    case 'ask': {
      const questions = Array.isArray(args.questions)
        ? questionList(args.questions, selectMultiple)
        : '';
      return questions ? [{ field: 'questions', value: questions }] : [];
    }
    case 'run_command':
      return plainInputs(typeof args.command === 'string' ? args : {}, [
        ['command', 'command'],
      ]);
    case 'read_file':
    case 'edit_file':
      return typeof args.path === 'string'
        ? [{ field: 'filePath', value: args.path }]
        : [];
    case 'write_file':
      return [
        ...(typeof args.path === 'string'
          ? [{ field: 'filePath' as const, value: args.path }]
          : []),
        ...(typeof args.content === 'string'
          ? [{ field: 'fileContents' as const, value: args.content }]
          : []),
      ];
    case 'web_search':
      return plainInputs(args, SEARCH_INPUTS);
    case 'web_fetch':
      return plainInputs(args, FETCH_INPUTS);
    default:
      return [];
  }
}

/** A call's inputs, a file tool's with the full path its result names. */
export function stepInputs(
  name: string,
  value: JsonValue | undefined,
  result: ToolResult | null,
  selectMultiple: string,
): StepInput[] {
  const inputs = argumentInputs(name, value, selectMultiple);
  if (!FILE_TOOLS.includes(name)) return inputs;
  const path =
    resolvedPath(result?.details)?.absolutePath ?? olderPath(name, result);
  if (path === undefined) return inputs;
  return [
    { field: 'filePath', value: path },
    ...inputs.filter((input) => input.field !== 'filePath'),
  ];
}

/** Whether a result holds the change an `edit_file` made: `diff` is made
 * for display, with line numbers and little context. */
export function editDiff(details: JsonValue | undefined): string | undefined {
  if (!record(details) || typeof details.diff !== 'string') return undefined;
  const { replacements, relativePath, absolutePath, firstChangedLine } =
    details;
  const whole = (value: JsonValue | undefined) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 1;
  const flag = (value: JsonValue | undefined) =>
    value === undefined || typeof value === 'boolean';
  const valid =
    typeof details.path === 'string' &&
    ((relativePath === undefined && absolutePath === undefined) ||
      resolvedPath(details) !== undefined) &&
    whole(replacements) &&
    (typeof details.patch === 'string'
      ? details.patchOmitted !== true
      : details.patch === undefined && details.patchOmitted === true) &&
    flag(details.diffTruncated) &&
    flag(details.patchOmitted) &&
    (firstChangedLine === undefined || whole(firstChangedLine));
  return valid ? details.diff : undefined;
}

/** How an `ask` that got no answer ended, from its result's text. */
export function askCanceled(text: string): { byUser: boolean } | undefined {
  switch (text.trim()) {
    case 'The user canceled this question.':
      return { byUser: true };
    case 'Question cancelled.':
    case 'Question canceled.':
      return { byUser: false };
    default:
      return undefined;
  }
}

/** Whether a call that failed did so because its question was given up. */
export function stepCanceled(name: string, result: ToolResult | null): boolean {
  return (
    name === 'ask' &&
    result?.isError === true &&
    askCanceled(result.text ?? '') !== undefined
  );
}

/** What a call gave back; undefined while there is nothing, and for a file
 * written in full, whose contents are among the inputs. */
export function stepOutput(
  name: string,
  value: JsonValue | undefined,
  result: ToolResult | null,
  done: boolean,
): StepOutput | undefined {
  if (!result) return undefined;
  const args = argsOf(value);
  if (result.isError) {
    const canceled =
      name === 'ask' ? askCanceled(result.text ?? '') : undefined;
    if (canceled) return { kind: 'canceled', ...canceled };
  } else {
    const diff =
      done && name === 'edit_file' ? editDiff(result.details) : undefined;
    if (diff) return { kind: 'diff', diff };
    if (
      done &&
      name === 'write_file' &&
      typeof args?.path === 'string' &&
      typeof args.content === 'string'
    )
      return undefined;
  }
  if (result.text === null) return undefined;
  const offset = [argsOf(result.details)?.offset, args?.offset].find(
    (at): at is number =>
      typeof at === 'number' && Number.isSafeInteger(at) && at >= 0,
  );
  return {
    kind: 'text',
    of: result.isError
      ? 'error'
      : name === 'read_file'
        ? 'file'
        : name === 'list_files'
          ? 'directory'
          : 'output',
    text: result.text,
    offset: offset ?? 0,
  };
}

/** A search the model's provider ran itself, kept beside the reply's parts
 * at the place it was made. */
export type ProviderSearch = {
  id: string;
  at: number;
  name: string;
  args: JsonValue;
  result: ToolResult;
};

export function providerSearches(
  value: JsonValue | undefined,
): ProviderSearch[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((search): ProviderSearch[] => {
      if (
        !record(search) ||
        typeof search.id !== 'string' ||
        typeof search.name !== 'string' ||
        typeof search.contentIndex !== 'number' ||
        !record(search.args)
      )
        return [];
      const failed = typeof search.error === 'string';
      return [
        {
          id: search.id,
          at: search.contentIndex,
          name: search.name,
          args: search.args,
          result: {
            isError: failed,
            text: failed
              ? (search.error as string)
              : JSON.stringify(
                  { ...search.args, results: search.sources ?? [] },
                  null,
                  2,
                ),
          },
        },
      ];
    })
    .sort((a, b) => a.at - b.at);
}

/** The most characters of one text an opened step lays out. The instance
 * keeps up to 60,000 of an output, and a written file can be longer. */
export const MAX_STEP_TEXT = 16_000;

export type BoundedText = { start: string; hidden: number; end: string };

/** The most that shows of a text that grows while the user reads away from its
 * end: what showed then, with room for more. */
const MAX_READ_TEXT = 2 * MAX_STEP_TEXT;

/** `text`, grown since it was shown as `shown`: with the same part left out,
 * so that nothing moves where the user reads. Past `MAX_READ_TEXT` it stands
 * still. One that does not go on from there, as another text or a shorter one,
 * has nothing to keep in place. */
export function grownText(text: string, shown: BoundedText): BoundedText {
  if (
    !text.startsWith(shown.start) ||
    text.length < shown.start.length + shown.hidden
  )
    return boundedText(text);
  if (shown.hidden === 0)
    return { start: text.slice(0, MAX_READ_TEXT), hidden: 0, end: '' };
  const from = shown.start.length + shown.hidden;
  return {
    start: shown.start,
    hidden: shown.hidden,
    end: text.slice(from, from + MAX_READ_TEXT - shown.start.length),
  };
}

/** What the instance puts before the newest lines of a command that runs, once
 * its output is longer than what it sends of it (`src/agent/runtime.ts`). */
const EARLIER_OMITTED = '… (earlier output omitted)\n';

/** `text` as someone goes on reading it who has read `kept`. The newest lines
 * of a command drop the ones before them, which must stay where they are read:
 * they are added to `kept`, after what says that some are missing if there are
 * lines between. Past `MAX_READ_TEXT` it grows no more. */
export function keptText(text: string, kept: string): string {
  if (!text.startsWith(EARLIER_OMITTED) || text === kept) return text;
  const newest = text.slice(EARLIER_OMITTED.length);
  // Where `kept` ends with what the newest lines start with.
  const line = newest.slice(0, newest.indexOf('\n') + 1) || newest;
  let at = kept.indexOf(line, Math.max(0, kept.length - newest.length));
  while (at >= 0 && !newest.startsWith(kept.slice(at)))
    at = kept.indexOf(line, at + 1);
  const all = at >= 0 ? kept.slice(0, at) + newest : `${kept}\n${text}`;
  return all.length > MAX_READ_TEXT ? kept : all;
}

/** A text's start and end, and how many characters between them are left
 * out. The cuts are at line ends where one is near. */
export function boundedText(text: string, limit = MAX_STEP_TEXT): BoundedText {
  if (text.length <= limit) return { start: text, hidden: 0, end: '' };
  const half = Math.floor(limit / 2);
  const near = Math.floor(half / 4);
  const before = text.lastIndexOf('\n', half);
  let from = before >= half - near ? before : half;
  const after = text.indexOf('\n', text.length - half);
  let to =
    after >= 0 && after <= text.length - half + near
      ? after + 1
      : text.length - half;
  // Neither cut splits a character in two.
  const low = (at: number) => /[\uDC00-\uDFFF]/.test(text.charAt(at));
  if (low(from)) from -= 1;
  if (low(to)) to += 1;
  return { start: text.slice(0, from), hidden: to - from, end: text.slice(to) };
}

/** The stored picture a `read_file` call showed the Agent: its attachment id. */
export function toolPicture(
  name: string,
  details: JsonValue | undefined,
): string | undefined {
  if (name !== 'read_file' || !record(details)) return undefined;
  const id = details.pictureId;
  return typeof id === 'string' && id ? id : undefined;
}
