/**
 * The work of an Agent's reply under one line: what it thought, the tools it
 * called and the words along the way, apart from its answer. The line says
 * how long the work took and folds it away; a message steered into the reply
 * splits it into work before and after it, each with a line of its own.
 */
import type { ChatItem, Step } from './transcript';

/** How a reply goes, or how it ended. */
export type WorkPhase =
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'incomplete';

/** When a reply's work began and ended, on the instance's clock (ms);
 * `endedAt` is `null` while it goes on, or when its end is not known. The
 * whole is `null` for a reply no run is known of. */
export type WorkTiming = { startedAt: number; endedAt: number | null } | null;

/** What a running reply does: a step of its own, or none. */
export type WorkNow = 'thinking' | 'writing' | 'waiting' | Step;

/** The line over a reply's work. */
export type WorkItem = {
  kind: 'work';
  key: string;
  phase: WorkPhase;
  timing: WorkTiming;
  /** Tool calls and compactions in the reply. */
  steps: number;
  /** While it runs. */
  now: WorkNow | null;
  /** Whether its work shows; `null` when there is none to show. */
  open: boolean | null;
  /** Names the user's choice to open or close it: another one once the
   * reply ended, so work left open while it ran still folds away. */
  choice: string;
};

/** The rows of a reply up to a message steered into it, or to its end. */
export type WorkSegment = {
  rows: ChatItem[];
  /** The steered message that ends it, and when the run took it in. */
  steer: {
    row: Extract<ChatItem, { kind: 'user' }>;
    at: string | null;
  } | null;
};

/** What the user opened (`true`) and closed, by `WorkItem.choice`. */
export type WorkChoices = Readonly<Record<string, boolean>>;

/** How long, in the two largest units: "1h 2m", "1m 12s", "5s". */
export function workDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${total % 60}s`;
  return `${total}s`;
}

/** The time each stretch between steered messages took; none for one next
 * to a message whose time is not known. */
function segmentTimings(
  timing: WorkTiming,
  segments: readonly WorkSegment[],
): WorkTiming[] {
  const marks = segments.map(({ steer }) => {
    const at = steer?.at ? Date.parse(steer.at) : Number.NaN;
    return Number.isNaN(at) ? null : at;
  });
  return segments.map((segment, index) => {
    if (!timing) return null;
    const startedAt = index === 0 ? timing.startedAt : marks[index - 1];
    if (startedAt === null) return null;
    if (segment.steer === null) return { startedAt, endedAt: timing.endedAt };
    const endedAt = marks[index];
    return endedAt === null ? null : { startedAt, endedAt };
  });
}

const isWork = (row: ChatItem) => row.kind === 'agent' || row.kind === 'steps';

function countSteps(rows: readonly ChatItem[]): number {
  return rows.reduce(
    (count, row) =>
      row.kind === 'steps'
        ? count + row.steps.filter((step) => step.kind !== 'thinking').length
        : count,
    0,
  );
}

/**
 * The rows of a reply with the line of its work over them. The answer, its
 * last text, shows under the work once the reply ended, with all after it;
 * until then all it says is work. What asks the user or tells how the reply
 * ended is never folded away. `id` names the reply, the same live and saved,
 * and with it what the user opened and closed in it.
 */
export function replyRows(
  id: string,
  reply: {
    segments: readonly WorkSegment[];
    phase: WorkPhase;
    timing: WorkTiming;
    now?: WorkNow;
  },
  choices: WorkChoices,
): ChatItem[] {
  const timings = segmentTimings(reply.timing, reply.segments);
  return reply.segments.flatMap(({ rows, steer }, index) => {
    // A reply goes on after a steered message: the work before it is done.
    const phase = steer ? 'completed' : reply.phase;
    const answer =
      phase === 'running'
        ? -1
        : rows.map((row) => row.kind).lastIndexOf('agent');
    const inWork = (row: ChatItem, at: number) =>
      isWork(row) && (answer === -1 || at < answer);
    const some = rows.some(inWork);
    const key = `work/${id}/${index}`;
    const choice = `${key}:${phase === 'running' ? 'live' : 'ended'}`;
    // Work that went wrong, or goes on, stays in view.
    const open = choices[choice] ?? phase !== 'completed';
    const line: WorkItem = {
      kind: 'work',
      key,
      phase,
      timing: timings[index],
      steps: countSteps(rows),
      now: phase === 'running' ? (reply.now ?? 'thinking') : null,
      open: some ? open : null,
      choice,
    };
    const says = steer
      ? rows.length > 0
      : some || line.timing !== null || phase !== 'completed';
    return [
      ...(says ? [line] : []),
      ...(open ? rows : rows.filter((row, at) => !inWork(row, at))),
      ...(steer ? [{ ...steer.row, choice: `steer/${id}/${index}` }] : []),
    ];
  });
}
