// @ts-self-types="./native-health.d.ts"
/**
 * @hatch/app/native/health — health data of the person who holds the phone,
 * for an App that holds the native capability `health`: Apple Health on an
 * iPhone, Health Connect on Android. Only the types the App declares in `read` and `write`.
 */
import { native } from './native.js';
import { nativeSupport } from './native-support.js';

const HEALTH = 'health';

/** A number over a period; the sum of a day. */
type Amount =
  | 'steps'
  | 'distance'
  | 'cycling-distance'
  | 'floors'
  | 'active-energy'
  | 'resting-energy'
  | 'exercise-minutes'
  | 'wheelchair-pushes';
/** A number at a moment; the sum of a day. */
type Intake = 'water' | 'energy-eaten' | 'caffeine';
/** A number at a moment; the lowest, highest and average of a day. */
type Reading =
  | 'heart-rate'
  | 'blood-oxygen'
  | 'respiratory-rate'
  | 'blood-glucose'
  | 'body-temperature';
/** A number at a moment; the average of a day. */
type Level =
  | 'resting-heart-rate'
  | 'walking-heart-rate'
  | 'heart-rate-variability'
  | 'vo2-max'
  | 'weight'
  | 'height'
  | 'body-fat'
  | 'lean-body-mass';

/**
 * Android has no `cycling-distance`, `resting-energy`, `exercise-minutes` and
 * `walking-heart-rate`, and before Android 16 perhaps no `mindfulness`: calls
 * fail with `type_unsupported`, and `status` does not name them. Its `distance`
 * is all of it, cycling too.
 *
 * Units, the same on every phone: `steps`, `floors`, `wheelchair-pushes`
 * count; `distance`, `cycling-distance`, `height` m; energy kcal;
 * `exercise-minutes` min; heart rates beats per minute;
 * `heart-rate-variability` ms; `blood-oxygen`, `body-fat` % (0 to 100);
 * `respiratory-rate` breaths per minute; `vo2-max` ml/(kg·min);
 * `blood-pressure` mmHg; `blood-glucose` mmol/L; `body-temperature` °C;
 * `weight`, `lean-body-mass` kg; `water` ml; `caffeine` mg.
 */
export type HealthType =
  | Amount
  | Intake
  | Reading
  | Level
  | 'blood-pressure'
  | 'workouts'
  | 'sleep'
  | 'mindfulness'
  | 'menstruation';

/** The phone computes the others by itself. */
export type WritableHealthType = Exclude<
  HealthType,
  'exercise-minutes' | 'walking-heart-rate' | 'heart-rate-variability'
>;

/** `asleep`: in no known stage. `light` is what Apple calls core sleep. */
export type SleepStage =
  | 'in-bed'
  | 'asleep'
  | 'awake'
  | 'light'
  | 'deep'
  | 'rem';

export type MenstrualFlow =
  | 'unspecified'
  | 'light'
  | 'medium'
  | 'heavy'
  | 'none';

/** Any other a phone knows is `other`. */
export type WorkoutActivity =
  | 'walking'
  | 'running'
  | 'cycling'
  | 'hiking'
  | 'swimming'
  | 'rowing'
  | 'elliptical'
  | 'stairs'
  | 'strength'
  | 'yoga'
  | 'pilates'
  | 'hiit'
  | 'dance'
  | 'other';

/** What a record of a type holds besides its time. */
type Holds<T extends HealthType> = T extends 'heart-rate-variability'
  ? {
      value: number;
      /** The formula. Never compare numbers of the two. */
      measure: 'sdnn' | 'rmssd';
    }
  : T extends Amount | Intake | Reading | Level
    ? { value: number }
    : T extends 'blood-pressure'
      ? { systolic: number; diastolic: number }
      : T extends 'workouts'
        ? {
            activity: WorkoutActivity;
            /** How long it was without its pauses; not to write. */
            minutes: number;
          }
        : T extends 'sleep'
          ? { stage: SleepStage }
          : T extends 'menstruation'
            ? {
                flow: MenstrualFlow;
                /**
                 * The first day of a cycle; null: the phone does not say, as
                 * Android of what another app recorded.
                 */
                cycleStart: boolean | null;
              }
            : unknown;

/**
 * A record. Times are Unix milliseconds; `end` is `start` for a moment, on
 * Android also for `menstruation`.
 */
export type HealthSample<T extends HealthType = HealthType> = {
  id: string;
  start: number;
  end: number;
  /** The app or device it comes from, by name. */
  source: string;
  /** This App wrote it. */
  own: boolean;
} & Holds<T>;

/** What a day comes to; `day` is `YYYY-MM-DD` where the phone is. */
export type HealthDay<T extends HealthType> = { day: string } & (T extends
  | Amount
  | Intake
  ? { sum: number }
  : T extends Reading
    ? { min: number; max: number; average: number }
    : T extends Level
      ? { average: number }
      : T extends 'blood-pressure'
        ? { systolic: number; diastolic: number }
        : T extends 'workouts' | 'mindfulness'
          ? {
              /** Minutes without pauses; where records overlap, once. */
              sum: number;
            }
          : {
              /** Minutes, all stages together. */
              asleep: number;
              light: number;
              deep: number;
              rem: number;
              awake: number;
              inBed: number;
            });

/** A `Date` or Unix milliseconds. */
export type Moment = Date | number;

/** A record to write. */
export type HealthEntry<T extends WritableHealthType> = T extends
  | Intake
  | Reading
  | Level
  | 'blood-pressure'
  ? { at: Moment } & Holds<T>
  : { start: Moment; end: Moment } & (T extends 'workouts'
      ? { activity?: WorkoutActivity }
      : T extends 'menstruation'
        ? { flow: MenstrualFlow; cycleStart: boolean }
        : Holds<T>);

/**
 * `allowed`; `refused`; `not-asked`: the system asks before the App's next
 * use; `unknown`: it asked, and an iPhone never tells an app that the user
 * refused reading. The App then sees no data, as if there were none.
 */
export type HealthAccess = 'allowed' | 'refused' | 'not-asked' | 'unknown';

type Access = {
  /** By type, those the App may ask to read. */
  read: Partial<Record<HealthType, HealthAccess>>;
  write: Partial<Record<WritableHealthType, HealthAccess>>;
  /**
   * Types the user lets Hatch read only from this moment on: nothing older is
   * in any answer, and the day it falls in is not whole.
   */
  readableFrom?: Partial<Record<HealthType, number>>;
};

export type HealthStatus = Access & {
  available: boolean;
  /**
   * Why it is not: `unsupported-device` (also in a Desk widget),
   * `not-granted` (the phone has it, but the App was not granted `health` on
   * its manage page), or `restricted` by whoever manages the phone. More may
   * come.
   */
  reason?: string;
  /** Whether the user of this phone allowed this App what it was granted. */
  consent: boolean;
};

export type HealthAnswer = Access & {
  /** False: the user put off the system's question. */
  answered: boolean;
};

const milliseconds = (moment: Moment) =>
  moment instanceof Date ? moment.getTime() : moment;

/**
 * Health data. Check `native.supports('health')` first. The first call but
 * `status` asks the user, so make it when they do something that needs it;
 * it waits for their answer. Calls fail with a `HostCallError`, whose `code`
 * says why: `not_consented` (the user said no: do not ask again until they
 * act; or they withdrew it), `not_in_front` (they were not asked yet, and are
 * only while the App is on screen, or did not answer; Android also refuses any
 * read so while Hatch is off it), `not_allowed` (the user does not let Hatch
 * write this type, or on Android read it), `type_not_granted`,
 * `type_unsupported` (this phone has no such data), `device_locked` (nothing can be read while the phone is locked), `busy`
 * (more than 60 calls in a minute), `unavailable`, `invalid_argument`,
 * `internal`.
 */
export const health = {
  /** What the App may use. Never asks the user. */
  async status(): Promise<HealthStatus> {
    const { capabilities, offered } = await nativeSupport();
    if (!capabilities.includes(HEALTH))
      return {
        available: false,
        reason: offered.includes(HEALTH) ? 'not-granted' : 'unsupported-device',
        consent: false,
        read: {},
        write: {},
      };
    return bare(await native.call<HealthStatus>(HEALTH, 'status'));
  },

  /**
   * Asks the user for everything the App was granted, where they were not
   * asked before; on Android also again for what they refused, in the end by
   * opening its settings. A refusal of the system's question is no error: see
   * `read` and `write`.
   */
  async request(): Promise<HealthAnswer> {
    return bare(await native.call<HealthAnswer>(HEALTH, 'request', {}, 0));
  },

  /**
   * What each day comes to, the oldest first: the last `days` with today, or
   * `from` to `to` (`YYYY-MM-DD`), both included; at most 366, in the time
   * zone the phone is in now. A day without data is left out, never 0: there
   * is none, or the user does not let the App read it. An App that keeps the
   * days elsewhere removes there one it asked for and did not get, but only
   * one that starts after `readableFrom` of `status`, and none when the whole
   * answer is empty: the user may have ended reading. Use this rather than
   * adding up samples, which a phone and a watch both record. A night counts
   * for the day it ends on, from 18:00 to 18:00.
   */
  async daily<T extends Exclude<HealthType, 'menstruation'>>(
    type: T,
    range: { days: number } | { from: string; to: string },
  ): Promise<HealthDay<T>[]> {
    const answer = await native.call<{ days: HealthDay<T>[] }>(
      HEALTH,
      'daily',
      { type, ...range },
      0,
    );
    return answer.days;
  },

  /**
   * The records that start from `from` up to before `to` (now), the oldest
   * first, at most `limit` (100, up to 1000) of them. `next` is the `cursor`
   * for those after them, with the same `from` and `to`; null: no more. Only
   * that says so: a page may have fewer records, or none, and a next one.
   */
  async samples<T extends HealthType>(
    type: T,
    range: { from: Moment; to?: Moment; limit?: number; cursor?: string },
  ): Promise<{ samples: HealthSample<T>[]; next: string | null }> {
    const { samples, next } = await native.call<{
      samples: HealthSample<T>[];
      next: string | null;
    }>(
      HEALTH,
      'samples',
      {
        type,
        from: milliseconds(range.from),
        to: range.to === undefined ? null : milliseconds(range.to),
        limit: range.limit ?? null,
        cursor: range.cursor ?? null,
      },
      0,
    );
    return { samples, next };
  },

  /** The newest record, or null. */
  async latest<T extends HealthType>(type: T): Promise<HealthSample<T> | null> {
    const answer = await native.call<{ sample: HealthSample<T> | null }>(
      HEALTH,
      'latest',
      { type },
      0,
    );
    return answer.sample;
  },

  /**
   * Adds up to 500 records of a type to the user's health record, all or
   * none, and answers their ids in the same order. Keep an id to remove its
   * record later. No record ends in the future or covers more than a day.
   */
  async write<T extends WritableHealthType>(
    type: T,
    entries: HealthEntry<T>[],
  ): Promise<string[]> {
    const samples = entries.map((entry) => ({
      ...entry,
      ...('at' in entry
        ? { at: milliseconds(entry.at) }
        : {
            start: milliseconds(entry.start),
            end: milliseconds(entry.end),
          }),
    }));
    // No time limit: after one the App would not know whether it was written.
    const answer = await native.call<{ ids: string[] }>(
      HEALTH,
      'write',
      { type, samples },
      0,
    );
    return answer.ids;
  },

  /**
   * Removes records this App wrote, and answers how many there were. Others
   * stay: an App cannot remove them.
   */
  async remove(type: WritableHealthType, ids: string[]): Promise<number> {
    const answer = await native.call<{ removed: number }>(
      HEALTH,
      'remove',
      { type, ids },
      0,
    );
    return answer.removed;
  },
};

/** Without the envelope's own field. */
function bare<T extends object>(answer: T): T {
  const { ok: _, ...rest } = answer as T & { ok?: true };
  return rest as T;
}
