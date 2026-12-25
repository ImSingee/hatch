// @ts-self-types="./native-alarm.d.ts"
/**
 * @hatch/app/native/alarm — alarms on the user's phone, for an App that
 * holds the native capability `alarm`. The phone keeps and rings them, with
 * the App closed and the phone silenced or offline; no App code runs then.
 */
import { native } from './native.js';

const ALARM = 'alarm';

type AlarmBase = {
  /** The App's own name for it: 1 to 64 letters, digits, `-` or `_`. */
  id: string;
  /** What the phone shows as it rings: one line of at most 80 characters. */
  title: string;
};

/** Rings once, at this moment (Unix milliseconds). */
export type AlarmAt = AlarmBase & { at: number };

/** Rings at a time of day, wherever the phone is then. */
export type AlarmTime = AlarmBase & {
  /** `HH:MM`, 24 hours. */
  time: string;
  /** 1 (Monday) to 7 (Sunday); without any it rings once, the next time. */
  weekdays?: number[];
};

export type Alarm = AlarmAt | AlarmTime;

/** `next` is when it rings next, in Unix milliseconds. */
export type SetAlarm = Alarm & { next: number };

export type AlarmStatus = {
  /** Whether the user of this phone allowed this App alarms. */
  consent: boolean;
  /**
   * `ready`; `limited`: something keeps an alarm from ringing as the user
   * expects (see `reasons`);
   * `unasked`: the system asks the user as the App sets its first alarm;
   * `denied`: none would ring until the user changes the phone's settings;
   * `unsupported`: no alarms here.
   */
  system: 'ready' | 'limited' | 'unasked' | 'denied' | 'unsupported';
  /**
   * Why it is `limited` (`no-full-screen`: the screen may stay dark;
   * `no-sound`: the volume for alarms is 0; `do-not-disturb`: the phone is in
   * total silence, or in Do Not Disturb without alarms, and one due before
   * that ends does not ring) or
   * `denied` (`notifications-off`,
   * `exact-alarms-off`, `alarms-off`: the user does not let Hatch set
   * alarms). More may come.
   */
  reasons: string[];
};

/**
 * Alarms of this App on this phone. Check `native.supports('alarm')` first.
 * Calls fail with a `HostCallError`, whose `code` says why:
 * `not_consented` (the user said no: do not ask again until they act),
 * `not_in_front` (they were not asked yet, and are only while the App is on
 * screen, or did not answer), `system_denied` (see `status()`), `too_many`,
 * `invalid_argument` (also a time that passed while they were asked),
 * `internal` (the phone could not keep the change). A `set` that fails set
 * nothing: tell the user.
 */
export const alarms = {
  /**
   * Sets an alarm, in place of the one with its id, and resolves once the
   * phone has it. The first call asks the user, so call it when they do
   * something that needs an alarm; it waits for their answer.
   */
  async set(alarm: Alarm): Promise<SetAlarm> {
    // No time limit: a yes after one would set an alarm the App gave up on.
    const answer = await native.call<{ alarm: SetAlarm }>(
      ALARM,
      'set',
      alarm,
      0,
    );
    return answer.alarm;
  },

  /** The App's alarms, the next one first. One that rang for good is gone. */
  async list(): Promise<SetAlarm[]> {
    return (await native.call<{ alarms: SetAlarm[] }>(ALARM, 'list')).alarms;
  },

  /** Removes it, and ends it if it rings now. No error when there is none. */
  async remove(id: string): Promise<void> {
    await native.call(ALARM, 'remove', { id });
  },

  /** Whether an alarm would ring here now. Never asks the user. */
  async status(): Promise<AlarmStatus> {
    if (!(await native.supports(ALARM)))
      return { consent: false, system: 'unsupported', reasons: [] };
    const { consent, system, reasons } = await native.call<AlarmStatus>(
      ALARM,
      'status',
    );
    return { consent, system, reasons };
  },
};
