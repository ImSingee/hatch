# Alarms

A native App that holds the `alarm` capability sets alarms on the phone it
runs on (`@hatch/app/native/alarm`). The phone's Hatch client keeps them and
rings them, with the App and the client closed, the phone silenced or
offline. No App code runs as one rings, and the instance never hears of them.

| Piece                                                   | Where                                                                                               |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| App API                                                 | `sdk-internal/app/src/native-alarm.ts`; for App authors `skills/building-apps/references/alarms.md` |
| Arguments, next ring time, what becomes of a kept alarm | `Alarms.kt` in `mobile/native/android/core`                                                         |
| Shared cases, which every shell's core runs             | `mobile/native/fixtures/alarms/schedule.json`                                                       |
| What is kept, the limits, when alarms go                | `AlarmHost.kt`, `NativeStanding.kt` in `clients/android/shell-core`                                 |
| Setting, ringing, settings                              | `Alarms.kt`, `AlarmActivity.kt` in `clients/android/app`                                            |

Only the Android client offers it yet. Desktop and the web player do not.

`alarm` is sensitive: besides the platform's grant, the phone's user allows
it per App, when the App first sets one
([Device consent](app-native-runtime.md)), and takes it back in Me, "App
permissions".

## Contract

Host calls `hatch.native.alarm.<method>`; answers are the usual envelope.

| Method   | Arguments                                               | Answer                         | Needs consent |
| -------- | ------------------------------------------------------- | ------------------------------ | ------------- |
| `set`    | `{ id, title, at }` or `{ id, title, time, weekdays? }` | `{ alarm }`                    | yes           |
| `list`   |                                                         | `{ alarms }`, next one first   | no            |
| `remove` | `{ id }`                                                |                                | no            |
| `status` |                                                         | `{ consent, system, reasons }` | no            |

- `id`: 1 to 64 letters, digits, `-` or `_`. Setting an id that exists
  replaces that alarm; if it rings now it goes on ringing, so that an App that
  sets its alarms anew cannot silence one (`remove` ends it). `title`: one line of plain text, at most 80 characters.
- `at` is a moment in Unix milliseconds and must be to come. `time` is
  `HH:MM` in the zone the phone is in then; `weekdays` are 1 (Monday) to 7
  (Sunday), and without any the alarm rings once, the next time it is that
  time. A time the clocks skip that day rings as much later; one they repeat
  rings the first time.
- An alarm in an answer is what was set, with `next`: when it rings next.
- `set` answers once the system has the alarm. It may wait for the user, so
  the SDK gives it no time limit.
- An App sees its own alarms only: at most 20, and 200 on a device.

`set` fails with `not_consented` (the user said no; the same run of the App
is not asked again), `not_in_front` (the user would have to be asked, and is
only while the App is on screen), `system_denied` (it would not ring),
`too_many` or `invalid_argument`.

An App off screen never asks the user, but may set alarms once they allowed
them. A Desk widget's engine is the same. An engine with no window, which
answers a tap on a glance or runs a background task, has no capability but the
one it was started for, so it sets none.

`status` answers `system`:

| `system`  | Means                                              | `reasons`                                                                                                                              |
| --------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `ready`   | It rings                                           |                                                                                                                                        |
| `limited` | It rings, but not as the user expects              | `no-full-screen` (the screen may stay dark), `no-sound` (volume or sound off), `do-not-disturb` (total silence is on now)              |
| `unasked` | The system asks the user as the first alarm is set |                                                                                                                                        |
| `denied`  | It would not ring, and `set` is refused            | `notifications-off`, `exact-alarms-off`, `alarms-off` (the system has a permission for alarms, and the user does not give it to Hatch) |

## What becomes of a kept alarm

The client's record is the truth. It is `alarms.json` in the signed-in
account's directory, written before the system is told. An alarm that rang
for the last time leaves it; a repeating one goes on. An alarm at a time of
day moves with the zone; one at a moment does not. How long one rings, and
what becomes of one that is late, is each system's own.

| Event                                                        | Its alarms                                                                                                                                                                                         |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-out, instance removed                                   | Go at once                                                                                                                                                                                         |
| Consent withdrawn on the device (Me, "App permissions")      | Go at once                                                                                                                                                                                         |
| Grant revoked or no longer declared, App archived or deleted | Go when the client next learns of it: the App or the client opens, or its periodic refresh runs. Until then one may still ring. Only the instance's definite answer counts, never a failed request |
| Session expired                                              | Stay, and ring: the user did not sign out                                                                                                                                                          |
| Another account signs in to the instance                     | The other accounts' go                                                                                                                                                                             |
| New deployment                                               | Stay                                                                                                                                                                                               |

The same App on two instances has two sets.

## Android

`AlarmManager.setAlarmClock` rings at the exact time in Doze too. The sound is
that of a notification, repeated by the system (`FLAG_INSISTENT`) with the
alarm usage, so it needs no process of ours and sounds with the ringer off.
Its full-screen intent shows `AlarmActivity` over the lock screen; on a phone
in use it is a heads-up notification.

The client itself rings an alarm. It looks at a kept one as it is due, when
the client starts, after the phone restarted, and when the clock, the zone or
a permission changed:

- Due by up to 10 minutes: it rings. Later than that: it was missed, which a
  silent notification says. A repeating one goes on either way.
- One the system calls for that is not in the record does not ring.
- It rings for 10 minutes at most, then it was missed.

| Android      | Exact alarms                                                                                                                 | Notifications                      | Full screen                                           |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------- |
| 8 to 9       | No permission                                                                                                                | On at install                      | No permission                                         |
| 10 to 11     | No permission                                                                                                                | On at install                      | At install                                            |
| 12 and 12L   | `SCHEDULE_EXACT_ALARM`, on at install. The user can turn it off, which drops every alarm; they are set again once it is back | On at install                      | At install                                            |
| 13           | `USE_EXACT_ALARM`, at install; nobody can turn it off                                                                        | The system asks at the first `set` | At install                                            |
| 14 and later | As 13                                                                                                                        | As 13                              | At install for an alarm app; the user can turn it off |

`USE_EXACT_ALARM` and the full-screen permission are for alarm and calendar
apps on Google Play: Hatch's client is distributed directly, and a release on
Play would need another way.

Not covered:

- After a restart the phone tells the client nothing until it is unlocked for
  the first time, and what the client keeps cannot be read before. An alarm
  due in that time does not ring then; it rings at the unlock if it is less
  than 10 minutes late.
- A force stop drops every alarm until the client is opened again.
- With notifications off, an alarm makes no sound and shows nothing. `set`
  refuses then. If they are turned off later, the client says so once when it
  is next opened, and `status` answers `denied`.
- Do Not Disturb set to total silence silences alarms too.
- A maker's battery saver may stop the client as a force stop does.
